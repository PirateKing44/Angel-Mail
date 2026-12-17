// The open list (folder or search), its read status, the conversations already fetched, and the
// actions that move mail around, each with Undo. Mirrors MailApp.tsx's loadList / moveOut.
import Foundation
import Observation
import SwiftUI

struct Toast: Identifiable, Equatable {
    let id = UUID()
    var text: String
    var undo: (@MainActor () async -> Void)?
    /// Undo send: how long the email waits, drawn as a bar running down under the text.
    var hold: Double?
    static func == (a: Toast, b: Toast) -> Bool { a.id == b.id }
}

enum ThreadAction: String {
    case done, undone, star, unstar, read, unread, trash, untrash, spam, unspam, unsubscribe, resubscribe, followup
}

@MainActor @Observable
final class MailStore {
    var folder: Folder = .inbox
    var query = ""
    /// Where a search looks (UI.18, SearchScope): the open folder unless widened.
    var scope: SearchScope = .folder(.inbox)
    var threads: [ThreadSummary] = []
    var status: [String: ListStatus] = [:]
    var next: String?
    var loading = false
    var loadingMore = false
    var loaded = false
    var error: String?
    var toast: Toast?
    /// How many sent emails wait in Follow up with no reply (comes with the Inbox and Follow up lists).
    var followUps = 0
    /// Emails waiting in Scheduled (Send later), sent with the Inbox list.
    var scheduledCount = 0
    /// Look-only mode (launch with `-SMLookOnly YES`): nothing is marked read and no action reaches the
    /// server. For checking the app on real mail without changing it.
    let lookOnly = UserDefaults.standard.bool(forKey: "SMLookOnly")

    private(set) var details: [String: ThreadDetail] = [:]
    private var seq = 0
    private let api = APIClient.shared
    private var toastTask: Task<Void, Never>?

    var title: String { query.isEmpty ? folder.label : "Search" }

    // MARK: list

    func reset(folder: Folder? = nil, query: String = "", scope: SearchScope? = nil) {
        if let folder { self.folder = folder }
        if let scope { self.scope = scope }
        self.query = query
        threads = []
        status = [:]
        next = nil
        loaded = false
        error = nil
        if query.isEmpty, let cached = readCache() {
            threads = cached.threads
            status = cached.status ?? [:]
        }
    }

    private var lastLoad = Date.distantPast
    /// Coming back to the app reloads, unless the list was just loaded.
    func refreshIfStale() async {
        if Date.now.timeIntervalSince(lastLoad) > 20 { await load() }
    }

    func load(busy: Bool = false) async {
        lastLoad = .now
        seq += 1
        let mine = seq
        loading = true
        defer { if mine == seq { loading = false } }
        do {
            let r: ThreadList = try await api.get(listPath(page: nil), busy: busy)
            if let n = r.followUps { followUps = n }
            if let n = r.scheduled { scheduledCount = n }
            guard mine == seq else { return }
            threads = sorted(r.threads)
            status = r.status ?? [:]
            next = r.next
            error = nil
            loaded = true
            if query.isEmpty { writeCache(r) }
            prefetch(Array(threads.prefix(6)))
        } catch {
            guard mine == seq, !(error is CancellationError), (error as? URLError)?.code != .cancelled else { return }
            // Keep what is on screen; say why it could not refresh.
            self.error = error.localizedDescription
            loaded = true
            if !threads.isEmpty { show(error.localizedDescription) }
        }
    }

    func loadMore() async {
        guard let page = next, !loadingMore, !loading else { return }
        loadingMore = true
        defer { loadingMore = false }
        let mine = seq
        guard let r: ThreadList = try? await api.get(listPath(page: page)), mine == seq else { return }
        let have = Set(threads.map(\.rowID))
        threads += r.threads.filter { !have.contains($0.rowID) }
        status.merge(r.status ?? [:]) { _, new in new }
        next = r.next
    }

    private func listPath(page: String?) -> String {
        var c = URLComponents()
        c.path = "/api/threads"
        c.queryItems = [URLQueryItem(name: "folder", value: query.isEmpty ? folder.rawValue : scope.apiFolder), URLQueryItem(name: "q", value: query)]
        if !query.isEmpty, scope == .everywhere { c.queryItems?.append(URLQueryItem(name: "everywhere", value: "1")) }
        if let page { c.queryItems?.append(URLQueryItem(name: "page", value: page)) }
        return c.string!
    }

    /// Newest first so the day headings run in order; Reminders and Scheduled keep the server's order (soonest first).
    private func sorted(_ list: [ThreadSummary]) -> [ThreadSummary] {
        (folder == .reminders || folder == .scheduled) && query.isEmpty ? list : list.sorted { $0.date > $1.date }
    }

    // MARK: conversations

    func cached(_ id: String) -> ThreadDetail? { details[id] }

    /// `busy`: the owner is waiting on it (nothing to show yet), so the busy envelope comes out.
    func detail(_ id: String, fresh: Bool = false, busy: Bool = false) async throws -> ThreadDetail {
        if !fresh, let d = details[id] { return d }
        let d: ThreadDetail = try await api.get("/api/threads/\(id)", busy: busy)
        details[id] = d
        return d
    }

    /// Fetch the top conversations ahead of time so opening one shows it at once: one at a time and
    /// after a pause, because Gmail's per-account limit is shared with the Mac app and the web app
    /// (six at once got "rate-limiting this account" on a real inbox, 2026-10-23). Stops at the
    /// first error.
    private var prefetching: Task<Void, Never>?
    func prefetch(_ list: [ThreadSummary]) {
        prefetching?.cancel()
        let ids = list.filter { $0.draftId == nil && details[$0.id] == nil }.prefix(3).map(\.id)
        prefetching = Task {
            try? await Task.sleep(for: .seconds(1.5))
            for id in ids {
                guard !Task.isCancelled, details[id] == nil else { continue }
                do { _ = try await detail(id) } catch { return }
                try? await Task.sleep(for: .milliseconds(400))
            }
        }
    }

    func markRead(_ t: ThreadSummary) {
        guard t.unread, !lookOnly else { return }
        update(t.id) { $0.unread = false }
        Task { let _: OK? = try? await api.post("/api/actions", ActionBody(ids: [t.id], action: "read"), busy: false) }
    }

    func refreshStatus(_ threadId: String) async {
        struct R: Codable { var status: [String: ReadStatus] }
        guard let r: R = try? await api.get("/api/status?thread=\(threadId)"), var d = details[threadId] else { return }
        d.status = r.status
        details[threadId] = d
    }

    func setDetail(_ id: String, _ change: (inout ThreadDetail) -> Void) {
        guard var d = details[id] else { return }
        change(&d)
        details[id] = d
    }

    // MARK: actions

    /// Which actions take a conversation out of the folder being shown.
    private func leaves(_ action: ThreadAction) -> Bool {
        switch action {
        case .done: folder == .inbox || folder == .important || (folder == .followup && query.isEmpty)
        case .undone: folder == .done
        case .trash: folder != .trash
        case .spam: folder != .spam
        case .unsubscribe: folder != .unsubscribed
        case .untrash: folder == .trash
        case .unspam: inSpam
        default: false
        }
    }

    private static let inverse: [ThreadAction: ThreadAction] = [
        .done: .undone, .undone: .done, .trash: .untrash, .untrash: .trash, .spam: .unspam, .unspam: .spam, .unsubscribe: .resubscribe,
    ]

    /// In Spam: the folder, or a row a search (Everywhere) found there.
    private var inSpam: Bool { query.isEmpty ? folder == .spam : scope == .folder(.spam) }
    func isSpam(_ t: ThreadSummary) -> Bool { inSpam || t.spam == true }

    /// Done, Trash, Spam, Unsubscribe, Move to Inbox: the row leaves at once, Undo puts it back.
    @discardableResult
    func move(_ t: ThreadSummary, _ asked: ThreadAction) -> Bool {
        // Move to Inbox on mail in Spam: the Spam label has to come off too.
        let action = asked == .undone && isSpam(t) ? .unspam : asked
        if lookOnly { show("Look-only mode: nothing changed"); return false }
        if action == .unsubscribe, isSpam(t) {
            show("This is in Spam: leave it there rather than unsubscribing (that confirms your address to spammers).")
            return false
        }
        let inFollowUp = folder == .followup && query.isEmpty
        let label: String = switch action {
        case .done: inFollowUp ? "Done: no follow-up needed" : "Marked done"
        case .undone: "Moved to Inbox"
        case .trash: "Moved to Trash"
        case .spam: "Marked as spam"
        case .unsubscribe: "Unsubscribing. Marked done"
        case .untrash, .unspam: "Moved to Inbox"
        default: ""
        }
        let idx = threads.firstIndex { $0.rowID == t.rowID } ?? 0
        let removed = leaves(action)
        if removed {
            threads.removeAll { $0.rowID == t.rowID }
        } else {
            update(t.id) {
                $0.inInbox = action == .undone || action == .unspam ? true : action == .done || action == .spam ? false : $0.inInbox
                if action == .spam || action == .unspam { $0.spam = action == .spam }
            }
        }
        if action == .done || action == .unsubscribe || action == .trash { Haptics.success() } else { Haptics.tap() }
        // Done in Follow up: Undo puts it back in that folder.
        let inverse = inFollowUp && action == .done ? .followup : Self.inverse[action]
        if removed && inFollowUp { followUps = max(0, followUps - 1) }
        if let inverse {
            show(label) { [weak self] in
                guard let self else { return }
                let _: OK? = try? await self.api.post("/api/actions", ActionBody(ids: [t.id], action: inverse.rawValue))
                if inverse == .followup { self.followUps += 1 }
                if removed, !self.threads.contains(where: { $0.rowID == t.rowID }) {
                    // Undo slides the row back into its place.
                    withAnimation(.smooth(duration: 0.3)) { self.threads.insert(t, at: min(idx, self.threads.count)) }
                } else {
                    self.update(t.id) { $0.inInbox = t.inInbox; $0.spam = t.spam }
                }
                self.show("Undone")
            }
        } else {
            show(label)
        }
        Task {
            do {
                if action == .unsubscribe {
                    let started: UnsubStarted = try await api.post("/api/unsubscribe", ["threadId": t.id])
                    await reportUnsubscribe(started, t)
                } else {
                    let _: OK = try await api.post("/api/actions", ActionBody(ids: [t.id], action: action.rawValue))
                }
            } catch {
                show(error.localizedDescription)
                await load()
            }
        }
        return true
    }

    /// The unsubscribe runs on the server once Undo's window has passed. Say so when the email had
    /// nothing to unsubscribe with, or it failed, rather than leave the owner thinking it worked.
    private func reportUnsubscribe(_ started: UnsubStarted, _ t: ThreadSummary) async {
        try? await Task.sleep(for: .milliseconds((started.startsInMs ?? 6000) + 8000))
        guard let r: UnsubState = try? await api.post("/api/unsubscribe", ["id": started.id], busy: false), let u = r.unsubscribe else { return }
        let who = t.participants.first { $0.name != "me" }?.display ?? "this sender"
        switch u.status {
        case "none": show("\(who) has no unsubscribe link in that email. It's in Done.")
        case "failed": show("Couldn't unsubscribe from \(who). \(u.detail ?? "")")
        default: break
        }
    }

    func toggleStar(_ t: ThreadSummary) {
        if lookOnly { return show("Look-only mode: nothing changed") }
        let on = !t.starred
        update(t.id) { $0.starred = on }
        setDetail(t.id) { $0.thread.starred = on }
        Haptics.tap()
        Task { let _: OK? = try? await api.post("/api/actions", ActionBody(ids: [t.id], action: on ? "star" : "unstar"), busy: false) }
    }

    func toggleRead(_ t: ThreadSummary) {
        if lookOnly { return show("Look-only mode: nothing changed") }
        let unread = !t.unread
        update(t.id) { $0.unread = unread }
        Haptics.tap()
        Task { let _: OK? = try? await api.post("/api/actions", ActionBody(ids: [t.id], action: unread ? "unread" : "read"), busy: false) }
    }

    /// Remind me: a conversation in the Inbox leaves it until then (Undo puts it back).
    func remind(_ t: ThreadSummary, at: Date?, condition: String, tz: String) async {
        if lookOnly { return show("Look-only mode: nothing changed") }
        struct Body: Encodable {
            var threadId: String
            var at: Double?
            var condition: String
            func encode(to encoder: Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(threadId, forKey: .threadId)
                try c.encode(at, forKey: .at)
                try c.encode(condition, forKey: .condition)
            }
            enum CodingKeys: String, CodingKey { case threadId, at, condition }
        }
        struct R: Codable { var reminder: ReminderInfo; var movedOut: Bool; var leftFollowUp: Bool? }
        let idx = threads.firstIndex { $0.rowID == t.rowID } ?? 0
        let leavesList = t.inInbox && (folder == .inbox || folder == .important) && query.isEmpty
        // Shown at once: the server takes a conversation in the Inbox out of it, so the row leaves
        // now. Its answer fills in the reminder; a failure puts the row back.
        let putBack = { [weak self] in
            guard let self, !self.threads.contains(where: { $0.rowID == t.rowID }) else { return }
            var back = t
            back.reminder = nil
            withAnimation(.smooth(duration: 0.3)) { self.threads.insert(back, at: min(idx, self.threads.count)) }
        }
        let said = "Remind me \(Remind.when(at, tz: tz))\(condition == "no_reply" ? " if no reply" : "")"
        if leavesList {
            threads.removeAll { $0.rowID == t.rowID }
        } else if t.inInbox {
            update(t.id) { $0.inInbox = false }
        }
        Haptics.success()
        show(said)
        do {
            let r: R = try await api.post("/api/reminders", Body(threadId: t.id, at: at?.ms, condition: condition))
            setDetail(t.id) { $0.reminder = r.reminder }
            if leavesList && !r.movedOut { putBack() }
            // Remind me again on a follow-up: it waits again, out of the Follow up folder.
            let leftFollowUp = r.leftFollowUp == true
            if leftFollowUp { followUps = max(0, followUps - 1) }
            let outFollowUp = folder == .followup && query.isEmpty && leftFollowUp
            if outFollowUp { threads.removeAll { $0.rowID == t.rowID } }
            if !leavesList && !outFollowUp {
                update(t.id) {
                    $0.reminder = r.reminder
                    if r.movedOut { $0.inInbox = false }
                }
            }
            show(said) { [weak self] in
                guard let self else { return }
                let _: OK? = try? await self.api.delete("/api/reminders?threadId=\(t.id.urlQuery)\(r.movedOut ? "&restore=1" : "")")
                if leftFollowUp {
                    let _: OK? = try? await self.api.post("/api/actions", ActionBody(ids: [t.id], action: ThreadAction.followup.rawValue))
                    self.followUps += 1
                }
                self.setDetail(t.id) { $0.reminder = t.reminder }
                if (leavesList && r.movedOut) || outFollowUp {
                    putBack()
                } else {
                    self.update(t.id) { $0.reminder = nil; $0.inInbox = t.inInbox }
                }
                self.show("Reminder removed")
            }
            if folder == .reminders { await load() }
        } catch {
            if leavesList { putBack() } else { update(t.id) { $0.inInbox = t.inInbox } }
            show(error.localizedDescription)
        }
    }

    func cancelReminder(_ threadId: String) async {
        do {
            let _: OK = try await api.delete("/api/reminders?threadId=\(threadId.urlQuery)")
            setDetail(threadId) { $0.reminder = nil }
            if folder == .reminders && query.isEmpty { threads.removeAll { $0.id == threadId } } else { update(threadId) { $0.reminder = nil } }
            show("Reminder cancelled")
        } catch {
            show(error.localizedDescription)
        }
    }

    func update(_ id: String, _ change: (inout ThreadSummary) -> Void) {
        for i in threads.indices where threads[i].id == id { change(&threads[i]) }
    }

    func show(_ text: String, undo: (@MainActor () async -> Void)? = nil, hold: Double? = nil) {
        toast = Toast(text: text, undo: undo, hold: hold)
        toastTask?.cancel()
        let id = toast?.id
        toastTask = Task {
            try? await Task.sleep(for: .seconds(hold.map { $0 + 0.4 } ?? (undo == nil ? 3.5 : 8)))
            if !Task.isCancelled, toast?.id == id { toast = nil }
        }
    }

    // MARK: cache (instant launch)

    private struct Cache: Codable { var threads: [ThreadSummary]; var status: [String: ListStatus]? }

    private var cacheURL: URL? {
        let account = APIClient.shared.account
        guard !account.isEmpty else { return nil }
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("Lists", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("\(account)-\(folder.rawValue).json")
    }

    private func readCache() -> Cache? {
        guard let u = cacheURL, let d = try? Data(contentsOf: u) else { return nil }
        return try? JSONDecoder().decode(Cache.self, from: d)
    }

    private func writeCache(_ r: ThreadList) {
        guard let u = cacheURL else { return }
        let c = Cache(threads: Array(sorted(r.threads).prefix(60)), status: r.status)
        if let d = try? JSONEncoder().encode(c) { try? d.write(to: u, options: .atomic) }
    }

    /// Clear cached thread details when switching accounts so one inbox never shows another's cached body.
    func clearDetails() {
        prefetching?.cancel()
        prefetching = nil
        details = [:]
    }

    /// Remove all cached list snapshots on sign-out or server switch.
    static func clearDiskCache() {
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("Lists", isDirectory: true)
        try? FileManager.default.removeItem(at: dir)
    }
}

struct ActionBody: Encodable {
    var ids: [String]
    var action: String
}

/// POST /api/unsubscribe { threadId } and { id } (app/api/unsubscribe/route.ts).
struct UnsubStarted: Decodable { var id: String; var startsInMs: Double? }
struct UnsubState: Decodable {
    struct Record: Decodable { var status: String; var detail: String? }
    var unsubscribe: Record?
}
