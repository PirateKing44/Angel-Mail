// Who is signed in and which inbox is open. Sign-in is the flow the Mac app and the old iPhone
// shell use: Google in the system sign-in sheet (it refuses embedded web views), back through
// sterlingmail://auth and /api/auth/handoff, which sets the 30-day session cookie.
import AuthenticationServices
import Observation
import SwiftUI
import WebKit

@MainActor @Observable
final class AppModel {
    enum Phase: Equatable { case starting, chooseServer, signedOut, needsAccess(AccessStatus), signedIn }

    var phase: Phase = .starting
    var me: Person?
    var demo = false
    var signUp: SignUpInfo?
    var accounts: [Account] = []
    var account = "" {
        didSet { APIClient.shared.account = account }
    }
    var reminderSettings = ReminderSettings()
    /// Undo send (lib/undosend.ts, Settings → Inbox → Sending): how long Send waits before the email goes.
    var undoSendSeconds = 10
    var snippets: [Snippet] = []
    var pendingCount = 0
    var notice: Notice?
    var error: String?
    /// The inbox list as the server last gave it: false until this launch has heard from it (the list
    /// shown meanwhile is the one kept on the phone), and why the last try failed.
    var accountsFresh = false
    var accountsError: String?
    private var accountsAt = Date.distantPast
    private var refreshing = false

    private let api = APIClient.shared
    private var authSession: ASWebAuthenticationSession?
    private let anchor = AuthAnchor()

    var currentAccount: Account? { accounts.first { $0.email == account } }
    /// Every address that is the owner's: replies leave these out of To and Cc.
    var myAddresses: Set<String> { Set(([account, me?.email ?? ""] + accounts.map(\.email)).filter { !$0.isEmpty }.map { $0.lowercased() }) }

    func start() async {
        // Nothing picked yet (and no server pinned in the build): the first screen asks.
        guard ServerChoice.current != nil else {
            phase = .chooseServer
            return
        }
        // Signed in last time: show the cached inbox at once and confirm the session behind it.
        if let saved = UserDefaults.standard.string(forKey: "sm_account"), !saved.isEmpty {
            account = saved
            accounts = AccountCache.load()
            phase = .signedIn
        }
        await Self.adoptWebCookies()
        await refreshSession()
        // Launched before the network was up (after a night, or on a train): a few more tries, further
        // apart each time, only while the list is still missing. Coming back to the app and opening the
        // inbox list try again too.
        for wait in [2, 5, 15, 45] where phase == .signedIn && !accountsFresh {
            try? await Task.sleep(for: .seconds(wait))
            await refreshAccountsIfNeeded()
        }
    }

    /// Every inbox there is to switch to: the list, or at least the one that is open. Never empty while
    /// signed in.
    var knownAccounts: [Account] {
        if account.isEmpty || accounts.contains(where: { $0.email == account }) { return accounts }
        return [Account(email: account, name: "", primary: accounts.isEmpty)] + accounts
    }

    /// Asks again for the inbox list while this launch doesn't have it yet, or (opening the inbox list)
    /// when it is a few minutes old: an inbox added on the web shows without starting the app again.
    func refreshAccountsIfNeeded(olderThan seconds: TimeInterval = .infinity) async {
        guard phase == .signedIn, !refreshing else { return }
        guard !accountsFresh || Date.now.timeIntervalSince(accountsAt) > seconds else { return }
        await refreshSession()
    }

    func refreshSession(pick: String? = nil) async {
        refreshing = true
        defer { refreshing = false }
        do {
            let s: Me
            do {
                s = try await api.get("/api/me")
            } catch let e as APIError where e.status == 403 && !account.isEmpty {
                // The inbox this phone remembers isn't one of this sign-in's any more (removed, or from
                // another server): ask again as the sign-in itself instead of being refused for good.
                api.account = ""
                s = try await api.get("/api/me")
            }
            signUp = s.signUp
            guard s.signedIn else {
                AccountCache.clear()
                phase = .signedOut
                return
            }
            accountsError = nil
            me = s.me ?? me
            demo = s.demo ?? false
            notice = s.notice
            // Signed in, but the server says this account doesn't have an active plan yet (cloud edition):
            // show a clear access screen instead of hitting 402s in an empty inbox.
            if let access = s.access, !access.ok {
                phase = .needsAccess(access)
                await Self.shareCookiesWithWebViews()
                return
            }
            // No list in the answer (an account that can't use the app yet): keep what we have.
            if let list = s.accounts, !list.isEmpty {
                accounts = list
                accountsFresh = true
                accountsAt = .now
                AccountCache.save(list)
            }
            let emails = accounts.map(\.email)
            let saved = UserDefaults.standard.string(forKey: "sm_account") ?? ""
            account = [pick ?? "", saved].first { !$0.isEmpty && emails.contains($0) } ?? emails.first ?? s.me?.email ?? account
            UserDefaults.standard.set(account, forKey: "sm_account")
            error = nil
            phase = .signedIn
            await Self.shareCookiesWithWebViews()
            Task { await loadExtras() }
        } catch let e as APIError where e.signedOut {
            phase = .signedOut
        } catch {
            // Offline at launch: stay on the cached inbox if there is one, with the list kept on the phone.
            api.account = account
            accountsError = error.localizedDescription
            self.error = error.localizedDescription
            if phase == .starting { phase = .signedOut }
        }
    }

    func loadExtras() async {
        if var s: ReminderSettings = try? await api.get("/api/reminders/settings") {
            // "8:00 AM" means 8:00 AM where the phone is, as in the web app.
            s.tz = TimeZone.current.identifier
            reminderSettings = s
        }
        if let r: SnippetList = try? await api.get("/api/snippets") { snippets = r.snippets }
        await loadMailSettings()
        await refreshPending()
    }

    /// Settings → Inbox (app/api/settings/mail). Read again when a settings page closes.
    func loadMailSettings() async {
        struct MailSettings: Decodable { var undoSendSeconds: Int? }
        if let s: MailSettings = try? await api.get("/api/settings/mail") { undoSendSeconds = max(0, s.undoSendSeconds ?? 10) }
    }

    /// Agent drafts waiting for the owner (the review queue) plus open proposal batches for the inbox the
    /// owner is in: the badge. Asks only for the numbers (`?counts=1`); a server from before that answers
    /// with the whole queue, and one from before the queue with the old shape.
    func refreshPending() async {
        if let c: PendingCounts = try? await api.get("/api/pending?counts=1") {
            let open = account.isEmpty ? c.proposals.values.reduce(0, +) : (c.proposals[account] ?? 0)
            pendingCount = c.drafts + open
        } else if let r: QueueList = try? await api.get("/api/pending?queue=1") {
            let proposals: ProposalList? = try? await api.get("/api/proposals")
            // Proposals count for the inbox the owner is in; agent drafts for all of them.
            pendingCount = r.waiting + (proposals?.proposals.filter { $0.status == "open" && (account.isEmpty || $0.account == account) }.count ?? 0)
        } else if let r: PendingList = try? await api.get("/api/pending") { pendingCount = r.pending.count }
    }

    /// Not now, or the button that only acknowledges it: closed on the server, so on every device.
    func closeNotice() {
        guard let n = notice else { return }
        notice = nil
        Task { let _: OK? = try? await api.post("/api/notice", ["id": n.id], busy: false) }
    }

    func press(_ a: Notice.Action, open: (URL) -> Void) {
        if let href = a.href {
            if let u = URL(string: href, relativeTo: APIClient.origin)?.absoluteURL { open(u) }
        } else if let post = a.post {
            Task {
                do {
                    let _: OK = try await api.post(post, a.body ?? [:])
                    closeNotice()
                } catch { self.error = error.localizedDescription }
            }
        } else {
            closeNotice()
        }
    }

    func switchAccount(_ email: String) {
        guard email != account else { return }
        account = email
        UserDefaults.standard.set(email, forKey: "sm_account")
        Haptics.select()
        Task { await refreshPending() }
    }

    // MARK: sign-in

    func signIn(invite: String = "") {
        error = nil
        let clean = invite.trimmingCharacters(in: .whitespacesAndNewlines)
        let suffix = clean.isEmpty ? "" : "&invite=\(clean.urlQuery)"
        authenticate("/api/auth/google?app=1\(suffix)")
    }

    func addInbox() {
        Task {
            guard let t: Ticket = try? await api.post("/api/auth/link-ticket", Empty(), busy: false) else {
                error = "Couldn't start adding an inbox. Try again."
                return
            }
            authenticate("/api/auth/google?link=1&app=1&ticket=\(t.ticket.urlQuery)")
        }
    }

    /// Re-approves an inbox in Google with calendar access (Schedule and invitation RSVPs).
    func allowCalendar(for email: String) {
        let primary = accounts.first { $0.email == email }?.primary ?? true
        if primary {
            authenticate("/api/auth/google?app=1&hint=\(email.urlQuery)")
        } else {
            Task {
                guard let t: Ticket = try? await api.post("/api/auth/link-ticket", Empty(), busy: false) else { return }
                authenticate("/api/auth/google?link=1&app=1&ticket=\(t.ticket.urlQuery)&hint=\(email.urlQuery)")
            }
        }
    }

    /// Connect Zoom (UI.24): Zoom's sign-in in the same sheet as Google's; the server's page comes back
    /// through sterlingmail://zoom?ok=1. True when Zoom said yes.
    func connectZoom() async -> Bool {
        struct Start: Decodable { var url: String?; var error: String? }
        guard let s: Start = try? await api.post("/api/zoom/connect", Empty(), busy: false), let raw = s.url, let url = URL(string: raw) else { return false }
        return await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "sterlingmail") { [weak self] callback, _ in
                Task { @MainActor in
                    self?.authSession = nil
                    let ok = callback.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "ok" }?.value } == "1"
                    done.resume(returning: ok)
                }
            }
            session.presentationContextProvider = anchor
            session.prefersEphemeralWebBrowserSession = false // Zoom remembers who is signed in
            authSession = session
            session.start()
        }
    }

    /// The first screen's choice: Angel Mail or a server of your own, already checked.
    func useServer(_ u: URL) async {
        ServerChoice.save(u)
        error = nil
        phase = .starting
        await start()
    }

    /// Back to the first screen (from sign-in). Cookies belong to the old server, so they go.
    func changeServer() async {
        guard ServerChoice.canChange else { return }
        await clearSession()
        ServerChoice.forget()
        error = nil
        phase = .chooseServer
    }

    private func clearSession() async {
        for c in HTTPCookieStorage.shared.cookies ?? [] { HTTPCookieStorage.shared.deleteCookie(c) }
        await WKWebsiteDataStore.default().removeData(ofTypes: [WKWebsiteDataTypeCookies], modifiedSince: .distantPast)
        UserDefaults.standard.removeObject(forKey: "sm_account")
        MailStore.clearDiskCache()
        forgetAccounts()
        me = nil
    }

    private func forgetAccounts() {
        notice = nil
        accounts = []
        accountsFresh = false
        accountsError = nil
        account = ""
        pendingCount = 0
        AccountCache.clear()
    }

    func signOut() async {
        let _: OK? = try? await api.post("/api/auth/logout", Empty())
        await clearSession()
        phase = .signedOut
    }

    private func authenticate(_ path: String) {
        // The server hands sign-in back through sterlingmail:// until every installed build also claims
        // angelmail:// (N.1c); handle(_:) already takes both.
        let session = ASWebAuthenticationSession(url: api.url(path), callbackURLScheme: "sterlingmail") { [weak self] callback, authError in
            Task { @MainActor in
                self?.authSession = nil
                if let callback {
                    await self?.handle(callback, fromSignIn: true)
                } else if let authError = authError as? ASWebAuthenticationSessionError, authError.code == .canceledLogin {
                    return
                } else if let authError {
                    self?.error = authError.localizedDescription
                }
            }
        }
        session.presentationContextProvider = anchor
        session.prefersEphemeralWebBrowserSession = false // Google remembers the accounts
        authSession = session
        session.start()
    }

    /// sterlingmail://auth?token=… after sign-in, sterlingmail://linked?account=… after adding an inbox.
    /// angelmail:// is the same (the new scheme, registered alongside the old one).
    static let urlSchemes: Set<String> = ["sterlingmail", "angelmail"]
    /// lib/linkcode.ts LINK_CODE_PREFIX (keep the two in step).
    static let linkCodePrefix = "lc."

    /// `fromSignIn`: the link came back to the sign-in sheet this app opened. A sign-in or added inbox
    /// arriving any other way (a link someone sent, opened from another app) is ignored, so nobody can
    /// sign this app into their own account (SEC.2).
    func handle(_ url: URL, fromSignIn: Bool = false) async {
        guard let scheme = url.scheme?.lowercased(), Self.urlSchemes.contains(scheme) else { return }
        let kind = url.host ?? ""
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let value = { (n: String) in items.first { $0.name == n }?.value ?? "" }
        guard fromSignIn || (kind != "auth" && kind != "linked") else { return }
        if kind == "auth" {
            var r = URLRequest(url: api.url("/api/auth/handoff?token=\(value("token").urlQuery)"))
            r.httpMethod = "GET"
            do {
                let (_, res) = try await api.session.data(for: r)
                if let http = res as? HTTPURLResponse, http.statusCode >= 400 {
                    error = "Sign-in didn't finish (status \(http.statusCode)). Try again."
                    return
                }
            } catch {
                self.error = error.localizedDescription
                return
            }
            await refreshSession()
        } else if kind == "linked" {
            // The server sends a sealed code (lib/linkconfirm.ts); this session hands it back to link
            // the inbox, then picks it.
            let code = value("account")
            if code.hasPrefix(Self.linkCodePrefix) {
                do {
                    let r: Linked = try await api.post("/api/auth/link-confirm", LinkCode(code: code), busy: false)
                    await refreshSession(pick: r.account)
                } catch {
                    self.error = error.localizedDescription
                    await refreshSession()
                }
            } else {
                await refreshSession(pick: code)
            }
        }
    }

    // MARK: cookies

    /// The web build kept its session in WebKit's cookie store; bring it over so the update does not
    /// sign the owner out.
    static func adoptWebCookies() async {
        let host = APIClient.origin.host ?? ""
        let have = HTTPCookieStorage.shared.cookies(for: APIClient.origin) ?? []
        guard !have.contains(where: { $0.name == "sm_session" }) else { return }
        let web = await WKWebsiteDataStore.default().httpCookieStore.allCookies()
        for c in web where host.hasSuffix(c.domain.trimmingCharacters(in: CharacterSet(charactersIn: "."))) {
            HTTPCookieStorage.shared.setCookie(c)
        }
    }

    /// Email bodies (pictures from the attachment route) and the web screens need the session too.
    static func shareCookiesWithWebViews() async {
        let store = WKWebsiteDataStore.default().httpCookieStore
        for c in HTTPCookieStorage.shared.cookies(for: APIClient.origin) ?? [] {
            await store.setCookie(c)
        }
    }
}

/// The inbox list kept on the phone, so switching inboxes works before (or without) the server's answer.
/// Addresses and names only, for the server in use; gone on sign-out and on changing servers.
enum AccountCache {
    private struct Kept: Codable { var server: String; var accounts: [Account] }
    private static let key = "sm_accounts"

    static func save(_ list: [Account]) {
        guard let d = try? JSONEncoder().encode(Kept(server: APIClient.origin.absoluteString, accounts: list)) else { return }
        UserDefaults.standard.set(d, forKey: key)
    }

    static func load() -> [Account] {
        guard let d = UserDefaults.standard.data(forKey: key), let k = try? JSONDecoder().decode(Kept.self, from: d), k.server == APIClient.origin.absoluteString else { return [] }
        return k.accounts
    }

    static func clear() { UserDefaults.standard.removeObject(forKey: key) }
}

struct Ticket: Codable { var ticket: String }
struct LinkCode: Codable { var code: String }
struct Linked: Codable { var account: String }
struct SnippetList: Codable { var snippets: [Snippet] }
struct PendingList: Codable { var pending: [Pending] }
/// GET /api/pending?counts=1: agent drafts waiting, open proposal batches per inbox.
struct PendingCounts: Codable { var drafts: Int; var proposals: [String: Int] }

private final class AuthAnchor: NSObject, ASWebAuthenticationPresentationContextProviding {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        UIApplication.shared.keyWindow ?? ASPresentationAnchor()
    }
}

extension UIApplication {
    var keyWindow: UIWindow? {
        connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first { $0.isKeyWindow }
    }
}

extension String {
    var urlQuery: String { addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? self }
}
