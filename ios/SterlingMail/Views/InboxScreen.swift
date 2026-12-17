// The inbox and every folder: large title with the inbox under it, folders on the title menu,
// swipes (left: Done, right: Unsubscribe; SwipeToAct.swift), pull to refresh, paging, Search and
// Compose in the glass bottom bar.
import SwiftUI

struct InboxScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(MailStore.self) private var mail
    @Environment(Router.self) private var router
    @Environment(\.scenePhase) private var scenePhase
    @State private var path: [ThreadSummary] = []
    @State private var searchText = ""
    @State private var searching = false
    /// Where the search looks (UI.18): it starts in the open folder; the scope bar widens it.
    @State private var searchScope: SearchScope = .folder(.inbox)
    @State private var scopeStart: SearchScope = .folder(.inbox)

    var body: some View {
        @Bindable var router = router
        NavigationStack(path: $path) {
            ThreadListView(open: open)
                .navigationTitle(mail.title)
                .navigationSubtitle(mail.query.isEmpty ? app.account : mail.scope.title(mail.query))
                .toolbarTitleMenu {
                    ForEach(Folder.allCases) { f in
                        Button {
                            go(f)
                        } label: {
                            Label(folderLabel(f), systemImage: f == mail.folder && mail.query.isEmpty ? "checkmark" : f.symbol)
                        }
                    }
                }
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Menu {
                            ForEach(Folder.allCases) { f in
                                Button {
                                    go(f)
                                } label: {
                                    Label(folderLabel(f), systemImage: f == mail.folder && mail.query.isEmpty ? "checkmark" : f.symbol)
                                }
                            }
                        } label: {
                            Image(systemName: "line.3.horizontal")
                        }
                        .accessibilityLabel("Folders")
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            router.accounts = true
                        } label: {
                            AccountBadge(email: app.account, name: app.currentAccount?.name ?? app.me?.name ?? "", pending: app.pendingCount)
                        }
                        .accessibilityLabel("Inboxes and settings")
                    }
                    DefaultToolbarItem(kind: .search, placement: .bottomBar)
                    ToolbarSpacer(.flexible, placement: .bottomBar)
                    ToolbarItem(placement: .bottomBar) {
                        Button {
                            router.compose = ComposeDraft(mode: .new)
                        } label: {
                            Image(systemName: "square.and.pencil")
                        }
                        .accessibilityLabel("Compose")
                    }
                }
                .searchable(text: $searchText, isPresented: $searching, prompt: "Search mail")
                .searchScopes($searchScope, activation: .onSearchPresentation) {
                    ForEach(SearchScope.choices(start: scopeStart), id: \.self) { s in
                        Text(s.label).tag(s)
                    }
                }
                .onSubmit(of: .search) { runSearch() }
                .onChange(of: searching) { _, on in
                    if on {
                        // Searching from Spam looks in Spam; from a search, where it looked.
                        let start = mail.query.isEmpty ? SearchScope.of(mail.folder) : mail.scope
                        if mail.query.isEmpty { scopeStart = start }
                        searchScope = start
                    } else if !mail.query.isEmpty {
                        go(mail.folder)
                    }
                }
                .onChange(of: searchScope) { _, s in
                    // A search already shown runs again in the new place.
                    if !mail.query.isEmpty, s != mail.scope { mail.reset(query: mail.query, scope: s) }
                }
                .navigationDestination(for: ThreadSummary.self) { t in
                    ThreadScreen(summary: t)
                }
        }
        .overlay(alignment: .bottom) { ToastView() }
        .sheet(item: $router.remind) { target in
            RemindSheet(thread: target.thread)
        }
        .sheet(item: $router.schedule) { thread in
            MeetingSheet(thread: thread)
        }
        .sheet(isPresented: $router.accounts) {
            AccountSheet()
        }
        .sheet(item: $router.approvals) { section in
            AgentDraftsView(initialSection: section)
        }
        .task(id: "\(app.account)|\(mail.folder.rawValue)|\(mail.query)|\(mail.scope.apiFolder)|\(mail.scope == .everywhere)") {
            guard !app.account.isEmpty else { return }
            openAgentProposalsByDefault()
            mail.reset(folder: mail.folder, query: mail.query)
            // The cached list shows at once; the envelope says a fresh one is on its way.
            await mail.load(busy: !mail.threads.isEmpty)
            openFromLaunch()
            // Keep the list fresh while it is on screen, like the web app (every minute).
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                if Task.isCancelled { break }
                if router.compose == nil { await mail.load() }
                await app.refreshPending()
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await app.refreshAccountsIfNeeded(); await mail.refreshIfStale(); await app.refreshPending() } }
        }
        .onChange(of: app.account) { _, _ in
            path = []
            searchText = ""
            searching = false
            mail.clearDetails()
            mail.reset(folder: .inbox)
        }
    }

    /// Launch arguments for checking screens without tapping: `-SMFolder sent` opens a folder,
    /// `-SMOpen 2` then opens that row (0 = top; drafts are skipped), `-SMCompose YES` a blank
    /// composer, `-SMAccounts YES` the inbox list. Used with -SMLookOnly, which never saves or sends.
    @State private var launchHandled = false
    private func openFromLaunch() {
        let d = UserDefaults.standard
        guard !launchHandled else { return }
        if let f = d.string(forKey: "SMFolder").flatMap(Folder.init(rawValue:)), f != mail.folder {
            mail.reset(folder: f)
            return // the folder change reloads and comes back here
        }
        launchHandled = true
        if d.bool(forKey: "SMAccounts") { router.accounts = true }
        if d.bool(forKey: "SMCompose") { router.compose = ComposeDraft(mode: .new) }
        guard d.object(forKey: "SMOpen") != nil else { return }
        let rows = mail.threads.filter { $0.draftId == nil }
        let n = d.integer(forKey: "SMOpen")
        if rows.indices.contains(n) { path = [rows[n]] }
    }

    /// Show the batch before the Inbox finishes loading. Explicit launch actions run after
    /// the rows arrive, and a mailto link takes priority even if it arrived before sign-in.
    private func openAgentProposalsByDefault() {
        guard !launchHandled else { return }
        let d = UserDefaults.standard
        guard d.object(forKey: "SMOpen") == nil,
              d.string(forKey: "SMFolder") == nil,
              !d.bool(forKey: "SMCompose"),
              !d.bool(forKey: "SMAccounts") else { return }
        launchHandled = true
        if router.compose == nil { router.approvals = .proposals }
    }

    private func open(_ t: ThreadSummary) {
        if let draftId = t.draftId {
            Task {
                do {
                    // Send later: a scheduled email comes off the schedule while it is open (so it can't go
                    // out halfway through an edit); closing the composer puts it back for the same time.
                    var scheduledAt: Date?
                    if let sc = t.scheduled, sc.status == "waiting" || sc.status == "failed" {
                        let _: OK = try await APIClient.shared.delete("/api/scheduled/\(sc.id)?edit=1", busy: true)
                        if sc.status == "waiting" { scheduledAt = Date(timeIntervalSince1970: sc.at / 1000) }
                        else { mail.show("It didn't send\(sc.error.map { ": \($0)" } ?? ""). Send it now or pick a new time.") }
                        mail.scheduledCount = max(0, mail.scheduledCount - 1)
                        if mail.folder == .scheduled { mail.threads.removeAll { $0.rowID == t.rowID } }
                    } else if t.scheduled?.status == "sending" {
                        return mail.show("It's going out right now")
                    }
                    let d: DraftData = try await APIClient.shared.get("/api/drafts/\(draftId)", busy: true)
                    var draft = ComposeDraft(draft: d, id: draftId)
                    draft.scheduledAt = scheduledAt
                    // An agent's draft opens with its review banner (Send / Send back / Discard).
                    if let a = t.agent { draft.review = .init(id: a.reviewId, agent: a.name, kind: a.kind, account: app.account, status: "waiting") }
                    router.compose = draft
                } catch {
                    mail.show(error.localizedDescription)
                }
            }
            return
        }
        path.append(t)
    }

    /// "Follow up · 3" in the folder menus while sent emails wait for an answer.
    private func folderLabel(_ f: Folder) -> String {
        if f == .scheduled && mail.scheduledCount > 0 { return "\(f.label) · \(mail.scheduledCount)" }
        return f == .followup && mail.followUps > 0 ? "\(f.label) · \(mail.followUps)" : f.label
    }

    private func go(_ f: Folder) {
        Haptics.select()
        path = []
        searchText = ""
        searching = false
        mail.reset(folder: f)
    }

    private func runSearch() {
        let q = searchText.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        mail.reset(query: q, scope: searchScope)
    }
}

/// The list itself, grouped under day headings.
struct ThreadListView: View {
    @Environment(AppModel.self) private var app
    @Environment(MailStore.self) private var mail
    @Environment(Router.self) private var router
    var open: (ThreadSummary) -> Void

    private var sections: [(String, [ThreadSummary])] {
        if (mail.folder == .reminders || mail.folder == .scheduled) && mail.query.isEmpty { return [("", mail.threads)] }
        var out: [(String, [ThreadSummary])] = []
        for t in mail.threads {
            let h = Fmt.dayHeading(t.date)
            if out.last?.0 == h { out[out.count - 1].1.append(t) } else { out.append((h, [t])) }
        }
        return out
    }

    var body: some View {
        List {
            if let n = app.notice, !n.shown.isEmpty, mail.folder == .inbox, mail.query.isEmpty {
                Section {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(alignment: .top) {
                            Text(n.text).font(.subheadline)
                            Spacer()
                            Button { app.closeNotice() } label: { Image(systemName: "xmark").font(.footnote.weight(.semibold)) }
                                .buttonStyle(.borderless).foregroundStyle(.secondary).accessibilityLabel("Not now")
                        }
                        HStack(spacing: 18) {
                            ForEach(n.shown, id: \.label) { a in
                                Button(a.label) { app.press(a) { router.web = WebPage(title: "AI Connections", url: $0) } }
                                    .buttonStyle(.borderless).font(.subheadline.weight(.semibold))
                            }
                        }
                    }
                    .padding(.vertical, 4)
                    .listRowBackground(Brand.green.opacity(0.12))
                }
            }
            if app.pendingCount > 0 && mail.folder == .inbox && mail.query.isEmpty {
                Section {
                    Button {
                        router.approvals = .drafts
                    } label: {
                        Label("\(app.pendingCount) from your agents \(app.pendingCount == 1 ? "is" : "are") waiting for you", systemImage: "sparkles")
                            .font(.subheadline.weight(.semibold))
                    }
                    .listRowBackground(Brand.green.opacity(0.12))
                }
            }
            // Sections keep their identity by day, so marking the top email of a day Done doesn't
            // rebuild (and cross-fade) the whole section.
            ForEach(sections, id: \.0) { heading, rows in
                Section {
                    ForEach(rows, id: \.rowID) { t in
                        row(t)
                    }
                } header: {
                    if !heading.isEmpty { Text(heading) }
                }
            }
            if mail.next != nil {
                HStack {
                    Spacer()
                    ProgressView()
                    Spacer()
                }
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
                .task { await mail.loadMore() }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Brand.cream)
        .refreshable {
            await mail.load()
            await app.refreshPending()
        }
        .overlay {
            if mail.threads.isEmpty {
                if !mail.loaded {
                    ProgressView()
                } else if let e = mail.error {
                    ContentUnavailableView {
                        Label("Couldn't load your mail", systemImage: "wifi.exclamationmark")
                    } description: {
                        Text(e)
                    } actions: {
                        Button("Try Again") { Task { await mail.load() } }
                    }
                } else if !mail.query.isEmpty {
                    ContentUnavailableView.search(text: mail.query)
                } else if mail.folder == .inbox {
                    ContentUnavailableView("You're all done", systemImage: "checkmark.seal", description: Text("Nothing left in your Inbox."))
                } else if mail.folder == .followup {
                    ContentUnavailableView("No one to follow up with", systemImage: mail.folder.symbol, description: Text("Emails you sent that get no reply come back here."))
                } else {
                    ContentUnavailableView("Nothing in \(mail.folder.label)", systemImage: mail.folder.symbol)
                }
            }
        }
    }

    @ViewBuilder
    private func row(_ t: ThreadSummary) -> some View {
        Button {
            open(t)
        } label: {
            ThreadRow(t: t, status: mail.status[t.id], remindersFolder: mail.folder == .reminders, followUpFolder: mail.folder == .followup && mail.query.isEmpty, mine: app.myAddresses)
        }
        .buttonStyle(RowButtonStyle())
        .listRowInsets(EdgeInsets(top: 10, leading: 14, bottom: 10, trailing: 16))
        .listRowBackground(Color.clear)
        // Both swipes act on letting go past a quarter of the row, no button to tap (SwipeToAct.swift,
        // 2026-10-25): left = Done, right = Unsubscribe on any mail from someone else
        // (ThreadSummary.canUnsubscribe). Locked: ios/scripts/check-swipes.sh fails the build if
        // either swipe goes. Remind me is in the long-press menu and the conversation's bottom bar.
        .rowSwipes(left: leftSwipe(t), right: rightSwipe(t))
        .contextMenu {
            ThreadActions(t: t)
        }
    }

    /// Done from the Inbox and Follow up; back to the Inbox from Done, Trash and Spam; nothing elsewhere.
    private func leftSwipe(_ t: ThreadSummary) -> RowSwipe? {
        if t.inInbox || (mail.folder == .followup && mail.query.isEmpty) {
            return RowSwipe(title: "Done", systemImage: "checkmark", tint: Brand.green) { mail.move(t, .done) }
        }
        guard mail.folder == .done || mail.folder == .trash || mail.folder == .spam else { return nil }
        let back: ThreadAction = mail.folder == .trash ? .untrash : mail.folder == .spam ? .unspam : .undone
        return RowSwipe(title: "Inbox", systemImage: "tray.and.arrow.down", tint: .blue) { mail.move(t, back) }
    }

    private func rightSwipe(_ t: ThreadSummary) -> RowSwipe? {
        guard t.canUnsubscribe, mail.folder != .unsubscribed else { return nil }
        return RowSwipe(title: "Unsubscribe", systemImage: "bell.slash", tint: .purple) { mail.move(t, .unsubscribe) }
    }
}

/// Long-press menu on a row; the same actions as ⌘K on the Mac.
struct ThreadActions: View {
    @Environment(AppModel.self) private var app
    @Environment(MailStore.self) private var mail
    @Environment(Router.self) private var router
    var t: ThreadSummary

    var body: some View {
        if mail.folder == .followup && mail.query.isEmpty {
            // Follow up: answer, wait longer, or let it go.
            Button { followUp() } label: { Label("Follow Up", systemImage: "arrowshape.turn.up.left") }
            Button { router.remind = RemindTarget(thread: t) } label: { Label("Remind Me Again", systemImage: "clock") }
            Button { act(.done) } label: { Label("Done", systemImage: "checkmark") }
            Divider()
        } else if mail.isSpam(t) {
            // In Spam this is the way back to the Inbox, so it comes first.
            Button { act(.unspam) } label: { Label("Not Spam", systemImage: "checkmark.shield") }
        } else if t.inInbox {
            Button { act(.done) } label: { Label("Mark Done", systemImage: "checkmark") }
        } else {
            Button { act(.undone) } label: { Label("Move to Inbox", systemImage: "tray.and.arrow.down") }
        }
        if mail.folder != .followup || !mail.query.isEmpty {
            Button { router.remind = RemindTarget(thread: t) } label: { Label("Remind Me", systemImage: "clock") }
        }
        Button { mail.toggleStar(t) } label: { Label(t.starred ? "Unstar" : "Star", systemImage: t.starred ? "star.slash" : "star") }
        Button { mail.toggleRead(t) } label: { Label(t.unread ? "Mark as Read" : "Mark as Unread", systemImage: t.unread ? "envelope.open" : "envelope.badge") }
        if t.canUnsubscribe {
            Button { act(.unsubscribe) } label: { Label("Unsubscribe", systemImage: "bell.slash") }
        }
        Divider()
        if !mail.isSpam(t) {
            Button(role: .destructive) { act(.spam) } label: { Label("Report Spam", systemImage: "xmark.octagon") }
        }
        Button(role: .destructive) { act(.trash) } label: { Label("Trash", systemImage: "trash") }
    }

    /// A reply to everyone on it, as the conversation's own Reply All.
    private func followUp() {
        Task {
            do {
                let d = try await mail.detail(t.id)
                router.compose = ComposeDraft.reply(.replyAll, to: d.thread, mine: app.myAddresses)
            } catch {
                mail.show(error.localizedDescription)
            }
        }
    }

    /// From the long-press menu the row isn't being swiped, so its removal is animated here.
    private func act(_ action: ThreadAction) {
        withAnimation(.smooth(duration: 0.3)) { _ = mail.move(t, action) }
    }
}

struct ThreadRow: View {
    var t: ThreadSummary
    var status: ListStatus?
    var remindersFolder = false
    var followUpFolder = false
    var mine: Set<String> = []

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Circle()
                .fill(t.unread ? Brand.green : .clear)
                .frame(width: 8, height: 8)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 5) {
                    if t.starred {
                        Image(systemName: "star.fill").font(.caption).foregroundStyle(.yellow)
                    }
                    if let agent = t.agent {
                        AgentChip(name: agent.name)
                    }
                    if let sc = t.scheduled, sc.status != "failed" {
                        Text("To \(Fmt.participants(t.participants))")
                    } else if t.draftId != nil {
                        Text("Draft").foregroundStyle(.red)
                    } else if followUpFolder, let who = waitingOn {
                        Text(who)
                    } else {
                        Text(Fmt.participants(t.participants))
                    }
                    if t.messageCount > 1 {
                        Text("\(t.messageCount)").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 6)
                    if t.lastFromMe, let status {
                        Checks(opened: status.seen)
                    }
                    if t.hasAttachment {
                        Image(systemName: "paperclip").font(.caption).foregroundStyle(.secondary)
                    }
                    Text(dateText)
                        .font(.subheadline)
                        .foregroundStyle(t.reminder?.status == "returned" ? .orange : .secondary)
                        .monospacedDigit()
                }
                .font(.body.weight(t.unread ? .semibold : .regular))
                .lineLimit(1)
                Text(t.subject.isEmpty ? "(no subject)" : t.subject)
                    .font(.subheadline.weight(t.unread ? .semibold : .regular))
                    .lineLimit(1)
                Text(t.snippet)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                if let sc = t.scheduled {
                    HStack(spacing: 3) {
                        Image(systemName: sc.status == "failed" ? "exclamationmark.circle" : "calendar.badge.clock")
                        Text(sc.status == "failed" ? "Didn't send\(sc.error.map { ": \($0)" } ?? "")" : sc.status == "sending" ? "Sending now" : "Sends \(SendLater.text(Date(timeIntervalSince1970: sc.at / 1000)))")
                    }
                        .font(.caption.weight(.medium))
                        .foregroundStyle(sc.status == "failed" ? .red : Brand.green)
                        .lineLimit(1)
                        .padding(.top, 2)
                } else if followUpFolder {
                    HStack(spacing: 3) {
                        Image(systemName: "clock.arrow.circlepath")
                        Text(Remind.sentAgo(t.reminder?.sentAt ?? t.reminder?.since ?? t.date))
                    }
                        .font(.caption.weight(.medium))
                        .foregroundStyle(Brand.green)
                        .lineLimit(1)
                        .padding(.top, 2)
                } else if t.label != nil || (t.reminder?.pending == true && !remindersFolder) || returned != nil {
                    HStack(spacing: 6) {
                        if let label = t.label { LabelChip(label: label) }
                        if let returned {
                            HStack(spacing: 3) {
                                Image(systemName: "clock.arrow.circlepath")
                                Text(returned)
                            }
                                .font(.caption.weight(.medium))
                                .foregroundStyle(.orange)
                                .lineLimit(1)
                        }
                        if let r = t.reminder, r.pending, !remindersFolder {
                            HStack(spacing: 3) {
                                Image(systemName: "clock")
                                Text(Remind.title(r))
                            }
                                .font(.caption.weight(.medium))
                                .foregroundStyle(.orange)
                                .lineLimit(1)
                        }
                    }
                    .padding(.top, 2)
                }
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    /// Your own email back in the Inbox: say why ("No reply · sent Oct 20").
    private var returned: String? { remindersFolder ? nil : Remind.returnedNote(t.reminder, lastFromMe: t.lastFromMe) }

    /// Follow up: the people it went to (else everyone on it who isn't you).
    private var waitingOn: String? {
        let who = Remind.waitingOn(t.reminder?.waitingOn ?? t.participants, mine: mine)
        return who.isEmpty ? nil : who
    }

    private var dateText: String {
        if remindersFolder, let r = t.reminder, r.pending { return Remind.when(r.at?.asDate) }
        return Fmt.list(t.date)
    }
}

/// The agent's name on a row it wrote (Agent drafts, Drafts).
struct AgentChip: View {
    var name: String
    var body: some View {
        Text(name)
            .font(.caption2.weight(.bold))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .foregroundStyle(Brand.green)
            .background(Brand.green.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
    }
}

struct LabelChip: View {
    var label: String
    var body: some View {
        Text(label)
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .foregroundStyle(color)
            .background(color.opacity(0.14), in: Capsule())
    }
    private var color: Color {
        switch label {
        case "marketing": .orange
        case "social": .blue
        case "news": .teal
        case "forums": .purple
        default: .gray
        }
    }
}

/// Rows highlight while pressed, as table cells do.
struct RowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(Color.primary.opacity(configuration.isPressed ? 0.08 : 0))
                    .padding(-6)
            )
    }
}

struct AccountBadge: View {
    var email: String
    var name: String
    var pending: Int

    var body: some View {
        Text(String((name.isEmpty ? email : name).first ?? "S").uppercased())
            .font(.system(size: 14, weight: .semibold, design: .rounded))
            .foregroundStyle(.white)
            .frame(width: 30, height: 30)
            .background(Brand.green.gradient, in: Circle())
            .overlay(alignment: .topTrailing) {
                if pending > 0 {
                    Circle().fill(.red).frame(width: 10, height: 10).offset(x: 2, y: -2)
                }
            }
    }
}

/// Undo send: a thin bar along the bottom of the toast that runs down while the email waits.
private struct HoldBar: View {
    let seconds: Double
    @State private var left: CGFloat = 1
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Rectangle()
            .fill(Color(red: 0.55, green: 0.85, blue: 0.68))
            .frame(height: 3)
            .scaleEffect(x: reduceMotion ? 1 : left, y: 1, anchor: .leading)
            .opacity(reduceMotion ? 0.6 : 1)
            .onAppear { withAnimation(.linear(duration: seconds)) { left = 0 } }
    }
}

struct ToastView: View {
    @Environment(MailStore.self) private var mail

    var body: some View {
        Group {
            if let t = mail.toast {
                HStack(spacing: 14) {
                    Text(t.text)
                        .font(.subheadline.weight(.medium))
                        .lineLimit(2)
                    if let undo = t.undo {
                        Button("Undo") {
                            mail.toast = nil
                            Haptics.tap()
                            Task { await undo() }
                        }
                        .font(.subheadline.weight(.bold))
                    }
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                .foregroundStyle(.white)
                .tint(Color(red: 0.55, green: 0.85, blue: 0.68))
                .background(Color(white: 0.12).opacity(0.94))
                .overlay(alignment: .bottom) {
                    if let hold = t.hold { HoldBar(seconds: hold) }
                }
                .clipShape(Capsule())
                .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
                .padding(.bottom, 72)
                .padding(.horizontal, 20)
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .id(t.id)
            }
        }
        .animation(.spring(duration: 0.35), value: mail.toast)
    }
}
