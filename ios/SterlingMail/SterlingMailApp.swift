// Angel Mail for iPhone: native SwiftUI screens on the server's JSON API.
// The inbox, conversations, composer, reminders, Schedule and accounts are native; email bodies
// render in small web views; the rarely used settings screens open the web app in a sheet.
import QuickLook
import SafariServices
import SwiftUI

@main
struct SterlingMailApp: App {
    @State private var app = AppModel()
    @State private var mail = MailStore()
    @State private var router = Router()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(app)
                .environment(mail)
                .environment(router)
                .tint(Brand.green)
                // mailto: links from other apps open a new email (UI.12: iOS sends them here once
                // this is the default email app); sign-in and inbox links go to AppModel.
                .onOpenURL { url in
                    if url.scheme?.lowercased() == "mailto" {
                        // A link that asks to compose takes priority over the launch review sheet.
                        router.approvals = nil
                        router.open(url)
                    } else { Task { await app.handle(url) } }
                }
                .task {
                    Busy.shared.install()
                    await app.start()
                }
        }
    }
}

/// Sheets any screen can open: the composer, Remind me, Schedule, a web page, Quick Look.
@MainActor @Observable
final class Router {
    var compose: ComposeDraft?
    var remind: RemindTarget?
    var schedule: MailThread?
    var safari: URL?
    var web: WebPage?
    var quickLook: URL?
    var accounts = false
    var approvals: AgentReviewSection?

    func open(_ url: URL) {
        switch url.scheme?.lowercased() {
        case "mailto":
            compose = ComposeDraft.mailto(url)
        case "http", "https":
            if url.absoluteString.hasPrefix(APIClient.origin.absoluteString) { web = WebPage(title: Brand.name, url: url) } else { safari = url }
        case "tel", "zoommtg", "zoomus", "sms", "facetime":
            UIApplication.shared.open(url)
        default:
            break
        }
    }
}

enum AgentReviewSection: Identifiable {
    case drafts, proposals
    var id: Self { self }
}

struct RemindTarget: Identifiable {
    var id: String { thread.rowID }
    var thread: ThreadSummary
}

struct WebPage: Identifiable {
    var id: String { url.absoluteString }
    var title: String
    var url: URL
}

extension URL: @retroactive Identifiable {
    public var id: String { absoluteString }
}

struct RootView: View {
    @Environment(AppModel.self) private var app
    @Environment(Router.self) private var router

    var body: some View {
        @Bindable var router = router
        Group {
            switch app.phase {
            case .starting:
                Brand.cream.ignoresSafeArea()
            case .chooseServer:
                ServerChoiceView()
            case .signedOut:
                SignInView()
            case .needsAccess(let access):
                AccessRequiredView(access: access)
            case .signedIn:
                InboxScreen()
            }
        }
        .animation(.default, value: app.phase)
        .sheet(item: $router.compose) { draft in
            // Its own identity: an email reopened after a failed send starts fresh even if the
            // sheet it replaces is still closing.
            ComposerView(draft: draft).id(draft.id)
        }
        .sheet(item: $router.safari) { url in
            SafariView(url: url).ignoresSafeArea()
        }
        .sheet(item: $router.web, onDismiss: { Task { await app.loadExtras(); await app.refreshAccountsIfNeeded(olderThan: 0) } }) { page in
            WebScreen(page: page)
        }
        .quickLookPreview($router.quickLook)
    }
}

struct SignInView: View {
    @Environment(AppModel.self) private var app
    @State private var invite = ""

    var body: some View {
        VStack(spacing: 18) {
            Spacer()
            Image(systemName: "envelope.fill")
                .font(.system(size: 54, weight: .semibold))
                .foregroundStyle(Brand.green)
            Text(Brand.name)
                .font(.largeTitle.bold())
            Text("Your Gmail, with your agents.")
                .foregroundStyle(.secondary)
            Spacer()
            if app.signUp?.inviteOnly == true {
                TextField("Invite code (new accounts)", text: $invite)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .padding(12)
                    .background(.background, in: RoundedRectangle(cornerRadius: 12))
            }
            Button {
                app.signIn(invite: invite)
            } label: {
                Label("Sign in with Google", systemImage: "person.crop.circle.badge.checkmark")
                    .font(.headline)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.glassProminent)
            .controlSize(.large)
            if let e = app.error {
                Text(e).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center)
            }
            if ServerChoice.canChange {
                Button {
                    Task { await app.changeServer() }
                } label: {
                    Text("\(APIClient.origin.host() ?? "") · Change server").font(.footnote)
                }
                .foregroundStyle(.secondary)
            }
        }
        .padding(28)
        .background(Brand.cream.ignoresSafeArea())
    }
}

/// Shown when the user signed in to a hosted server whose account isn't active yet.
/// App Store compliant: checks account status and lets the user refresh or sign out, with no in-app purchase flow.
struct AccessRequiredView: View {
    let access: AccessStatus
    @Environment(AppModel.self) private var app
    @State private var checking = false

    var body: some View {
        VStack(spacing: 18) {
            Spacer()
            Image(systemName: "person.badge.clock.fill")
                .font(.system(size: 50, weight: .semibold))
                .foregroundStyle(Brand.green)
            Text("Account setup needed")
                .font(.title2.bold())
                .multilineTextAlignment(.center)
            Text(access.message ?? "Finish setting up your \(Brand.name) account on the web, then tap Refresh below.")
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            if let email = app.me?.email {
                Text("Signed in as \(email)")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Button {
                checking = true
                Task {
                    await app.refreshSession()
                    checking = false
                }
            } label: {
                Text(checking ? "Checking…" : "Refresh status")
                    .font(.headline)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.glassProminent)
            .controlSize(.large)
            .disabled(checking)
            Button("Sign out") {
                Task { await app.signOut() }
            }
            .foregroundStyle(.secondary)
        }
        .padding(28)
        .background(Brand.cream.ignoresSafeArea())
    }
}

/// The first screen (roadmap M3.6 / G.6): Angel Mail, the hosted service, in one tap, or the address of
/// a server of your own. Either is checked against its /api/health before it is kept.
struct ServerChoiceView: View {
    @Environment(AppModel.self) private var app
    @State private var address = ""
    @State private var busy = false
    @State private var hostedError: String?
    @State private var ownError: String?
    @FocusState private var typing: Bool

    var body: some View {
        VStack(spacing: 18) {
            Spacer()
            Image(systemName: "envelope.fill")
                .font(.system(size: 54, weight: .semibold))
                .foregroundStyle(Brand.green)
            Text("Welcome to \(Brand.name)")
                .font(.largeTitle.bold())
                .multilineTextAlignment(.center)
            Text("Use the hosted service, or a server of your own.")
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Spacer()
            Button {
                Task { await connect(ServerChoice.hosted, hosted: true) }
            } label: {
                Text("Use \(Brand.name)")
                    .font(.headline)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.glassProminent)
            .controlSize(.large)
            .disabled(busy)
            if let e = hostedError { Text(e).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center) }
            HStack {
                Rectangle().frame(height: 1).foregroundStyle(.quaternary)
                Text("or your own server").font(.footnote).foregroundStyle(.secondary).fixedSize()
                Rectangle().frame(height: 1).foregroundStyle(.quaternary)
            }
            .padding(.vertical, 4)
            HStack(spacing: 10) {
                TextField("mail.example.com", text: $address)
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .focused($typing)
                    .onSubmit { own() }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .background(RoundedRectangle(cornerRadius: 10).strokeBorder(.quaternary))
                Button("Connect") { own() }
                    .buttonStyle(.glass)
                    .disabled(busy || address.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            if let e = ownError { Text(e).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center) }
        }
        .padding(28)
        .background(Brand.cream.ignoresSafeArea())
        .overlay { if busy { ProgressView().controlSize(.large) } }
    }

    private func own() {
        switch ServerChoice.clean(address) {
        case .failure(let e):
            ownError = e.message
        case .success(let u):
            Task { await connect(u, hosted: false) }
        }
    }

    private func connect(_ u: URL, hosted: Bool) async {
        busy = true
        hostedError = nil
        ownError = nil
        typing = false
        if let e = await ServerChoice.check(u) {
            if hosted { hostedError = e.message } else { ownError = e.message }
            busy = false
            return
        }
        Haptics.select()
        await app.useServer(u)
    }
}

struct SafariView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController {
        let vc = SFSafariViewController(url: url)
        vc.dismissButtonStyle = .close
        return vc
    }
    func updateUIViewController(_ vc: SFSafariViewController, context: Context) {}
}
