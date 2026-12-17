// Remind Me, inboxes and settings, agent drafts, and the web screens.
import SwiftUI
import WebKit

// MARK: Remind Me

/// The Remind Me sheet: presets with their times, pick a date and time, if no reply /
/// regardless. On a conversation it sets the reminder; in the composer it sets the draft's choice.
struct RemindSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(MailStore.self) private var mail
    @Environment(\.dismiss) private var dismiss
    var thread: ThreadSummary?
    var draftChoice: Binding<OutgoingMail.Remind?>?

    @State private var condition = "no_reply"
    @State private var picking = false
    @State private var picked = Calendar.current.date(byAdding: .day, value: 1, to: .now) ?? .now

    init(thread: ThreadSummary) {
        self.thread = thread
        _condition = State(initialValue: thread.lastFromMe ? "no_reply" : "always")
    }

    init(draftChoice: Binding<OutgoingMail.Remind?>) {
        self.draftChoice = draftChoice
        _condition = State(initialValue: draftChoice.wrappedValue?.condition ?? "no_reply")
    }

    private var current: ReminderInfo? {
        guard let thread else { return nil }
        return mail.cached(thread.id)?.reminder ?? thread.reminder
    }

    var body: some View {
        NavigationStack {
            List {
                if let r = current, r.pending {
                    Section {
                        Label(Remind.title(r), systemImage: "clock.badge.checkmark").foregroundStyle(.orange)
                    }
                }
                Section {
                    ForEach(Remind.presets(app.reminderSettings)) { o in
                        Button {
                            choose(o.at)
                        } label: {
                            HStack {
                                Text(o.label).foregroundStyle(Color.primary)
                                Spacer()
                                Text(o.at == nil ? "¯\\_(ツ)_/¯" : Remind.when(o.at))
                                    .foregroundStyle(.secondary)
                                    .font(.subheadline)
                            }
                        }
                    }
                    Button {
                        withAnimation(.snappy) { picking.toggle() }
                    } label: {
                        HStack {
                            Text("pick a date and time").foregroundStyle(Color.primary)
                            Spacer()
                            Image(systemName: "chevron.right")
                                .rotationEffect(.degrees(picking ? 90 : 0))
                                .foregroundStyle(.tertiary)
                        }
                    }
                    if picking {
                        DatePicker("When", selection: $picked, in: Date.now..., displayedComponents: [.date, .hourAndMinute])
                            .datePickerStyle(.graphical)
                        Button("Remind me \(Remind.when(picked))") { choose(picked) }
                            .font(.headline)
                    }
                }
                Section {
                    conditionRow("if no reply", "no_reply")
                    conditionRow("regardless", "always")
                }
                if draftChoice != nil {
                    Section {
                        Button("Don't remind me", role: .destructive) {
                            draftChoice?.wrappedValue = OutgoingMail.Remind(off: true)
                            dismiss()
                        }
                    }
                } else if let r = current, r.pending, let thread {
                    Section {
                        Button("Remove Reminder", role: .destructive) {
                            dismiss()
                            Task { await mail.cancelReminder(thread.id) }
                        }
                    }
                }
            }
            .navigationTitle("Remind Me")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel("Close")
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func conditionRow(_ title: String, _ value: String) -> some View {
        Button {
            condition = value
            Haptics.select()
        } label: {
            HStack {
                Text(title).foregroundStyle(Color.primary)
                Spacer()
                if condition == value { Image(systemName: "checkmark").foregroundStyle(Brand.green) }
            }
        }
    }

    private func choose(_ at: Date?) {
        if let draftChoice {
            draftChoice.wrappedValue = OutgoingMail.Remind(at: at?.ms, condition: condition)
            Haptics.select()
            dismiss()
            return
        }
        guard let thread else { return }
        dismiss()
        Task { await mail.remind(thread, at: at, condition: condition, tz: app.reminderSettings.tz) }
    }
}

// MARK: Inboxes and settings

struct AccountSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var signOutAsk = false
    @State private var star: StarRepo?
    @AppStorage("sm_starred") private var starred = false

    var body: some View {
        NavigationStack {
            List {
                Section("Inboxes") {
                    ForEach(app.knownAccounts) { a in
                        Button {
                            app.switchAccount(a.email)
                            dismiss()
                        } label: {
                            HStack(spacing: 12) {
                                Avatar(person: Person(name: a.name, email: a.email), size: 34)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(a.name.isEmpty ? a.email : a.name).foregroundStyle(Color.primary)
                                    Text(a.email).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                if a.email == app.account { Image(systemName: "checkmark").foregroundStyle(Brand.green) }
                            }
                        }
                    }
                    if !app.accountsFresh {
                        if app.accountsError != nil {
                            HStack {
                                Text(app.accounts.isEmpty ? "Couldn't load your inboxes." : "Couldn't check for changes to your inboxes.")
                                    .font(.subheadline).foregroundStyle(.secondary)
                                Spacer()
                                Button("Retry") { Task { await app.refreshAccountsIfNeeded() } }
                                    .buttonStyle(.borderless)
                            }
                        } else if app.accounts.isEmpty {
                            HStack(spacing: 10) {
                                ProgressView()
                                Text("Loading your inboxes…").font(.subheadline).foregroundStyle(.secondary)
                            }
                        }
                    }
                    Button {
                        app.addInbox()
                    } label: {
                        Label("Add Inbox", systemImage: "plus.circle")
                    }
                }
                Section {
                    Button {
                        dismiss()
                        router.approvals = .drafts
                    } label: {
                        HStack {
                            Label { Text("Agent drafts").foregroundStyle(Color.primary) } icon: { Image(systemName: "sparkles") }
                            Spacer()
                            if app.pendingCount > 0 {
                                Text("\(app.pendingCount)").font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                                    .padding(.horizontal, 8).padding(.vertical, 2).background(.red, in: Capsule())
                            }
                        }
                    }
                }
                Section("Settings") {
                    web("Snippets", "curlybraces", panel: "snippets")
                    web("Signature", "signature", panel: "signature")
                    web("Reminder Settings", "clock.badge.questionmark", panel: "reminders")
                    web("Calendar & Video", "video", panel: "calendar")
                    web("Unsubscribes", "bell.slash", panel: "unsubscribed")
                    web("All Settings", "gearshape", panel: "settings")
                    web("AI Connections", "sparkles", panel: "ai")
                    web("Agent Access (MCP)", "key", panel: "agent")
                    web("Full Web App", "safari", panel: nil)
                }
                // Star on GitHub (lib/starprompt.ts): only while the repository is public (/api/star),
                // until it is starred from this iPhone.
                if let star, let url = URL(string: star.url ?? ""), star.repo != nil, !starred {
                    Section {
                        Button {
                            starred = true
                            openURL(url)
                        } label: {
                            HStack {
                                Label { Text("Star on GitHub").foregroundStyle(Color.primary) } icon: { Image(systemName: "star.fill").foregroundStyle(.yellow) }
                                Spacer()
                                if let n = star.stars, n > 0 { Text("\(n)").foregroundStyle(.secondary) }
                            }
                        }
                    } footer: {
                        Text("\(Brand.name) is open source. A star helps other people find it.")
                    }
                }
                Section {
                    Button("Sign Out", role: .destructive) { signOutAsk = true }
                } footer: {
                    Text("\(Brand.name) \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "") · \(APIClient.origin.host() ?? "")\(app.demo ? " · demo" : "")")
                }
            }
            .navigationTitle(Brand.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                }
            }
            .confirmationDialog("Sign out of \(Brand.name) on this iPhone?", isPresented: $signOutAsk, titleVisibility: .visible) {
                Button("Sign Out", role: .destructive) { Task { await app.signOut() } }
            }
            // Its own task, so closing the sheet doesn't cut it off.
            .onAppear { Task { await app.refreshAccountsIfNeeded(olderThan: 300) } }
            .task { if !starred { star = try? await APIClient.shared.get("/api/star") } }
        }
    }

    private func web(_ title: String, _ icon: String, panel: String?) -> some View {
        Button {
            var c = URLComponents(url: APIClient.origin, resolvingAgainstBaseURL: false)!
            c.path = "/"
            c.queryItems = [URLQueryItem(name: "account", value: app.account)] + (panel.map { [URLQueryItem(name: "panel", value: $0)] } ?? [])
            dismiss()
            router.web = WebPage(title: title, url: c.url!)
        } label: {
            Label { Text(title).foregroundStyle(Color.primary) } icon: { Image(systemName: icon) }
        }
    }
}

/// What /api/star answers: the repository while it is public, else `repo` null.
struct StarRepo: Decodable {
    var repo: String?
    var url: String?
    var stars: Int?
}

// MARK: Agent drafts

/// The agent review queue: every email an agent wrote for the owner, waiting first, then what happened to
/// the rest. Tap opens a waiting one in the composer (Send / Send back / Discard); swipe left sends it
/// back with a note.
struct AgentDraftsView: View {
    @Environment(AppModel.self) private var app
    @Environment(MailStore.self) private var mail
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss
    @State private var items: [QueueItem]?
    @State private var error: String?
    @State private var sendBack: QueueItem?
    @State private var note = ""
    @State private var tab: AgentReviewSection
    @State private var proposals: [Proposal]?
    // Proposals: Waiting | History, the reply being edited, the label being named, Auto triage settings.
    @State private var propTab = 0
    @State private var history: [Proposal]?
    @State private var historyCount = 0
    @State private var editing: (proposal: Proposal, item: Proposal.Item)?
    @State private var replyText = ""
    @State private var labelFor: (proposal: Proposal, item: Proposal.Item)?
    @State private var labelName = ""
    @State private var triage = false
    @State private var sweeping = false
    @State private var previewThread: ThreadSummary?

    init(initialSection: AgentReviewSection) {
        _tab = State(initialValue: initialSection)
    }

    var body: some View {
        NavigationStack {
            Group {
                if tab == .proposals {
                    proposalsList
                } else if let items, items.isEmpty {
                    ContentUnavailableView("No agent drafts", systemImage: "sparkles", description: Text("When Codex, Claude or another agent writes an email for you through \(Brand.name), it waits here for you."))
                } else if let items {
                    List {
                        let waiting = items.filter { $0.status == "waiting" }
                        let handled = items.filter { $0.status != "waiting" }
                        if !waiting.isEmpty {
                            Section("Waiting for you") { ForEach(waiting) { row($0) } }
                        }
                        if !handled.isEmpty {
                            Section("Handled") { ForEach(handled) { row($0) } }
                        }
                    }
                } else if let error {
                    ContentUnavailableView("Couldn't load", systemImage: "exclamationmark.triangle", description: Text(error))
                } else {
                    ProgressView()
                }
            }
            .navigationTitle(tab == .drafts ? "Agent drafts" : "Agent proposals")
            .navigationBarTitleDisplayMode(.inline)
            .safeAreaInset(edge: .top) {
                VStack(spacing: 8) {
                    Picker("", selection: $tab) {
                        Text("Drafts").tag(AgentReviewSection.drafts)
                        Text("Proposals\(openProposals > 0 ? " (\(openProposals))" : "")").tag(AgentReviewSection.proposals)
                    }
                    .pickerStyle(.segmented)
                    if tab == .proposals {
                        HStack {
                            Picker("", selection: $propTab) {
                                Text("Waiting").tag(0)
                                Text("History\(historyCount > 0 ? " (\(historyCount))" : "")").tag(1)
                            }
                            .pickerStyle(.segmented)
                            .onChange(of: propTab) { _, t in if t == 1 { Task { await loadHistory() } } }
                            Button { Task { await sweep() } } label: {
                                if sweeping { ProgressView() } else { Image(systemName: "wand.and.sparkles") }
                            }
                            .disabled(sweeping)
                            .accessibilityLabel("Sweep now: sort this inbox and draft the replies it needs")
                            Button { triage = true } label: { Image(systemName: "clock.arrow.2.circlepath") }
                                .accessibilityLabel("Auto triage settings")
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 6)
                // Solid, so the list never shows through the controls while it scrolls.
                .background(Color(.systemGroupedBackground).ignoresSafeArea(edges: .top))
            }
            .scrollEdgeEffectStyle(.hard, for: .top)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                }
            }
            .alert("Send back to \(sendBack?.agent ?? "the agent")", isPresented: Binding(get: { sendBack != nil }, set: { if !$0 { sendBack = nil } })) {
                TextField("What should change?", text: $note)
                Button("Cancel", role: .cancel) { note = "" }
                Button("Send back") {
                    let text = note // read now: the field is cleared below, before the task runs
                    if let item = sendBack { Task { await decide(item, "return", note: text) } }
                    note = ""
                }
            } message: {
                Text("The agent sees your note and can revise the draft. Nothing is sent.")
            }
            .alert("Label", isPresented: Binding(get: { labelFor != nil }, set: { if !$0 { labelFor = nil } })) {
                TextField("Label name", text: $labelName)
                Button("Cancel", role: .cancel) {}
                Button("Use label") {
                    let name = labelName.trimmingCharacters(in: .whitespaces)
                    if let f = labelFor, !name.isEmpty { Task { await edit(f.proposal, f.item, ["action": "label", "label": name]) } }
                }
            }
            .sheet(isPresented: Binding(get: { editing != nil }, set: { if !$0 { editing = nil } })) { replyEditor }
            .sheet(isPresented: $triage) { AutoTriageView() }
            .sheet(item: $previewThread) { s in
                NavigationStack {
                    ThreadScreen(summary: s)
                        .toolbar {
                            ToolbarItem(placement: .topBarLeading) {
                                Button("Done") { previewThread = nil }
                            }
                        }
                }
            }
            .task { await load() }
            .refreshable { await load() }
        }
    }

    private func row(_ it: QueueItem) -> some View {
        Button {
            Task { await open(it) }
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    AgentChip(name: it.agent)
                    Text((it.mail.to + it.mail.cc).map(\.display).joined(separator: ", "))
                        .font(.body.weight(it.status == "waiting" ? .semibold : .regular))
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    if (it.mail.attachments ?? []).contains(where: { $0.inline != true }) {
                        Image(systemName: "paperclip").font(.caption).foregroundStyle(.secondary)
                    }
                    Text(Fmt.list(it.decidedAt ?? it.createdAt)).font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
                }
                Text(it.mail.subject.isEmpty ? "(no subject)" : it.mail.subject)
                    .font(.subheadline.weight(it.status == "waiting" ? .semibold : .regular))
                    .lineLimit(1)
                Text(it.status == "returned" && !it.note.isEmpty ? "Your note: \(it.note)" : it.status == "waiting" && it.revisedLine != nil ? "\(it.revisedLine!) · \(it.firstLine)" : it.firstLine)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                Text(it.statusLine)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(statusColor(it))
                    .padding(.top, 1)
            }
            .foregroundStyle(it.status == "waiting" ? Color.primary : Color.secondary)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            if it.open {
                Button { sendBack = it } label: { Label("Send back", systemImage: "arrowshape.turn.up.left") }
                    .tint(.indigo)
            }
        }
        .contextMenu {
            if it.open {
                Button { sendBack = it } label: { Label("Send back…", systemImage: "arrowshape.turn.up.left") }
                Button(role: .destructive) { Task { await decide(it, "discard") } } label: { Label("Discard", systemImage: "trash") }
            }
        }
    }

    private func statusColor(_ it: QueueItem) -> Color {
        switch it.status {
        case "waiting": it.kind == "send_request" ? .orange : .secondary
        case "sent": .green
        case "returned": .indigo
        case "failed": .red
        default: .secondary
        }
    }

    private func load() async {
        do {
            let r: QueueList = try await APIClient.shared.get("/api/pending?queue=1")
            items = r.items
            let p: ProposalList? = try? await APIClient.shared.get("/api/proposals")
            proposals = p?.proposals ?? []
            historyCount = p?.history?.byAccount?[app.account] ?? 0
            if propTab == 1 { await loadHistory() }
            app.pendingCount = r.waiting + openProposals
            if tab == .drafts && r.waiting == 0 && openProposals > 0 { tab = .proposals }
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// Agent proposals shows the inbox the owner is in: its batches, its count, its History.
    private func inInbox(_ p: Proposal) -> Bool { app.account.isEmpty || p.account == app.account }
    private var openProposals: Int { proposals?.filter { $0.status == "open" && inInbox($0) }.count ?? 0 }

    // MARK: proposals

    /// Batches of inbox work from agents and Auto triage. Each item has a switch (on by default), an
    /// action menu (Done → Remind me tomorrow…), swipe left or × to remove it; tapping a Reply opens its
    /// text to edit. Approve runs the items that are on ("Approve 7 of 12"); replies become drafts in
    /// Agent drafts, never sent. Decided batches move to History (kept 30 days).
    @ViewBuilder private var proposalsList: some View {
        List {
            if propTab == 1 {
                historySections
            } else if let proposals {
                let open = proposals.filter { $0.status == "open" && inInbox($0) }
                if open.isEmpty {
                    ContentUnavailableView("Nothing waiting", systemImage: "tray.full", description: Text("When an agent or Auto triage suggests inbox work (archive, unsubscribe, reply, remind you later), it waits here for your OK. Tap the wand to sweep your inbox now."))
                        .listRowBackground(Color.clear)
                }
                ForEach(open) { p in
                    Section {
                        if !p.rationale.isEmpty {
                            Text(p.rationale).font(.footnote).foregroundStyle(.secondary)
                        }
                        ForEach(p.waiting) { it in proposalRow(p, it) }
                        HStack {
                            Button {
                                Task { await decideProposal(p, approveOn: true) }
                            } label: {
                                Label(p.approveLabel, systemImage: "checkmark.circle.fill").font(.subheadline.weight(.semibold))
                            }
                            .disabled(!p.waiting.contains(where: \.approvable))
                            Spacer()
                            Button("Turn down all", role: .destructive) { Task { await decideProposal(p, approveOn: false) } }
                                .font(.subheadline)
                        }
                        .buttonStyle(.borderless)
                        Text("Replies go to Agent drafts. Nothing is sent.").font(.caption).foregroundStyle(.secondary)
                    } header: {
                        proposalHeader(p, trailing: Fmt.list(p.createdAt))
                    }
                }
            } else {
                ProgressView()
            }
        }
    }

    private func proposalHeader(_ p: Proposal, trailing: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                AgentChip(name: p.agent)
                Text(p.title.isEmpty ? "Inbox cleanup" : p.title).textCase(nil).font(.subheadline.weight(.semibold)).foregroundStyle(Color.primary).lineLimit(1)
                Spacer()
                Text(trailing).textCase(nil).font(.caption)
            }
            if p.source == "auto" {
                Text("Auto · \(p.model ?? p.agent)").textCase(nil).font(.caption2).foregroundStyle(.secondary)
            }
        }
    }

    private func summaryFor(_ it: Proposal.Item) -> ThreadSummary {
        ThreadSummary(
            id: it.threadId,
            subject: it.thread.subject,
            snippet: it.reason,
            participants: it.thread.from.isEmpty ? [] : [Person(name: it.thread.from, email: "")],
            date: Date().timeIntervalSince1970 * 1000,
            unread: false,
            starred: false,
            inInbox: true,
            messageCount: 1,
            hasAttachment: false,
            lastFromMe: false
        )
    }

    private func proposalRow(_ p: Proposal, _ it: Proposal.Item) -> some View {
        let changed = it.proposed.map { $0.action != it.action } ?? false
        return HStack(alignment: .top, spacing: 10) {
            Toggle("", isOn: Binding(get: { it.isOn }, set: { on in Task { await edit(p, it, ["included": on]) } }))
                .labelsHidden()
                .fixedSize()
                .tint(Color.accentColor)
                .accessibilityLabel(it.isOn ? "On: runs when you approve" : "Off: won't run")
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline) {
                    Button { previewThread = summaryFor(it) } label: {
                        Text(it.thread.from.isEmpty ? "—" : it.thread.from).font(.subheadline.weight(.semibold)).lineLimit(1)
                    }
                    .buttonStyle(.plain)
                    Spacer(minLength: 4)
                    actionMenu(p, it, changed: changed)
                }
                Button { previewThread = summaryFor(it) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(it.thread.subject.isEmpty ? "(no subject)" : it.thread.subject).font(.subheadline).lineLimit(1)
                        if !it.reason.isEmpty {
                            Text(it.reason).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if it.action == "reply" {
                    Button {
                        replyText = it.params.body ?? ""
                        editing = (p, it)
                    } label: {
                        Text((it.params.body ?? "").isEmpty ? "Write the reply…" : it.params.body!)
                            .font(.footnote)
                            .lineLimit(4)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(8)
                            .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
                    }
                    .buttonStyle(.borderless)
                    .foregroundStyle(Color.primary)
                    .padding(.top, 3)
                }
            }
            .opacity(it.isOn ? 1 : 0.45)
            Button { Task { await remove(p, it) } } label: { Image(systemName: "xmark").font(.caption.weight(.semibold)).foregroundStyle(.secondary) }
                .buttonStyle(.borderless)
                .accessibilityLabel("Remove from this batch")
                .padding(.top, 2)
        }
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            Button { Task { await edit(p, it, ["included": !it.isOn]) } } label: { Label(it.isOn ? "Off" : "On", systemImage: it.isOn ? "pause.circle" : "checkmark.circle") }
                .tint(it.isOn ? .gray : .green)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            Button(role: .destructive) { Task { await remove(p, it) } } label: { Label("Remove", systemImage: "xmark") }
        }
    }

    /// The action pill: what this item will do, and what it can become.
    private func actionMenu(_ p: Proposal, _ it: Proposal.Item, changed: Bool) -> some View {
        Menu {
            Button { Task { await edit(p, it, ["action": "done"]) } } label: { Label("Mark done", systemImage: "checkmark") }
            Menu {
                ForEach(["later today", "tomorrow", "this weekend", "next week"], id: \.self) { w in
                    Button(w.capitalized) { Task { await edit(p, it, ["action": "remind", "when": w]) } }
                }
                Button("Someday") { Task { await edit(p, it, ["action": "remind", "when": "someday"]) } }
            } label: { Label("Remind me", systemImage: "clock") }
            Button {
                Task {
                    if it.action != "reply" { await edit(p, it, ["action": "reply"]) }
                    replyText = it.params.body ?? ""
                    editing = (p, it)
                }
            } label: { Label("Reply (draft)", systemImage: "arrowshape.turn.up.left") }
            Button { Task { await edit(p, it, ["action": "unsubscribe"]) } } label: { Label("Unsubscribe", systemImage: "envelope.badge.shield.half.filled") }
            Button { Task { await edit(p, it, ["action": "star"]) } } label: { Label("Star", systemImage: "star") }
            Button {
                labelName = it.params.label ?? ""
                labelFor = (p, it)
            } label: { Label("Label…", systemImage: "tag") }
        } label: {
            HStack(spacing: 2) {
                if changed { Circle().frame(width: 5, height: 5) }
                Text(it.actionLabel).lineLimit(1)
                Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold))
            }
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .foregroundStyle(pillColor(it.action))
            .background(pillColor(it.action).opacity(0.12), in: Capsule())
        }
        .menuStyle(.button)
        .buttonStyle(.borderless)
    }

    private func pillColor(_ action: String) -> Color {
        switch action {
        case "done": Color.accentColor
        case "unsubscribe", "trash": .red
        case "remind": .orange
        case "reply", "draft_reply": .blue
        default: .secondary
        }
    }

    /// The reply's text before approving. Saving keeps it on the item; approving puts it in Agent drafts.
    private var replyEditor: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 8) {
                if let e = editing {
                    Text("To \(e.item.thread.from) · \(e.item.thread.subject)").font(.footnote).foregroundStyle(.secondary).lineLimit(2)
                }
                TextEditor(text: $replyText)
                    .font(.body)
                    .scrollContentBackground(.hidden)
                    .padding(8)
                    .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
                Text("Approving saves this as a draft in Agent drafts. It isn't sent.").font(.caption).foregroundStyle(.secondary)
            }
            .padding()
            .navigationTitle("Reply")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { editing = nil } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        let text = replyText
                        if let e = editing { Task { await edit(e.proposal, e.item, ["action": "reply", "body": text]) } }
                        editing = nil
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder private var historySections: some View {
        if let history, history.isEmpty {
            ContentUnavailableView("No history yet", systemImage: "clock", description: Text("Batches you approve or turn down move here and are kept for 30 days."))
                .listRowBackground(Color.clear)
        } else if let history {
            ForEach(history) { p in
                Section {
                    ForEach(p.items) { it in
                        VStack(alignment: .leading, spacing: 2) {
                            HStack {
                                Text(it.thread.from.isEmpty ? "—" : it.thread.from).font(.subheadline.weight(.semibold)).lineLimit(1)
                                Spacer()
                                Text("\(it.actionLabel) · \(statusText(it))").font(.caption.weight(.medium)).foregroundStyle(it.status == "applied" ? Color.green : it.status == "failed" ? Color.red : Color.secondary).lineLimit(1)
                            }
                            Text(it.thread.subject.isEmpty ? "(no subject)" : it.thread.subject).font(.subheadline).lineLimit(1)
                        }
                        .foregroundStyle(.secondary)
                    }
                } header: {
                    proposalHeader(p, trailing: Fmt.list(p.decidedAt ?? p.createdAt))
                }
            }
        } else {
            ProgressView()
        }
    }

    private func statusText(_ it: Proposal.Item) -> String {
        switch it.status {
        case "applied": "Done"
        case "failed": "Failed" + (it.result?.note.map { ": \($0)" } ?? "")
        case "dismissed": "Turned down"
        case "undone": "Undone"
        case "expired": "Expired"
        case "pending": "Waiting"
        default: "Working…"
        }
    }

    /// Sweep now (roadmap UI.19, ⇧T on the web): one auto-triage pass over this inbox between the
    /// scheduled ones (POST /api/autotriage/run with `sweep`). Its batch lands here; approving turns its
    /// replies into Agent drafts; nothing is applied or sent. A pass a worker or the agent on the API
    /// writes arrives later: pull to refresh.
    private func sweep() async {
        let inbox = app.account.isEmpty ? (app.accounts.first?.email ?? "") : app.account
        guard !inbox.isEmpty, !sweeping else { return }
        sweeping = true
        defer { sweeping = false }
        struct Body: Encodable { var account: String; var sweep = true }
        struct R: Decodable { var result: TriageRun }
        mail.show("Sweeping \(inbox)…")
        do {
            let r: R = try await APIClient.shared.post("/api/autotriage/run", Body(account: inbox), account: inbox, busy: false, timeout: 290)
            let x = r.result
            let rules = x.model.localizedCaseInsensitiveContains("built-in rules") ? " · built-in rules, so replies are a short holding note" : ""
            if let e = x.error { mail.show("Sweep stopped: \(e)") }
            else if x.jobId != nil && x.proposalId == nil { mail.show(x.working == true ? "The agent is sweeping; pull to refresh in a minute" : "Your worker is sweeping; pull to refresh in a minute") }
            else if x.candidates == 0 { mail.show("Sweep: nothing new to sort") }
            else if x.items == 0 { mail.show("Sweep: looked at \(x.candidates), nothing to suggest\(rules)") }
            else { mail.show("Sweep: \(x.items) \(x.items == 1 ? "suggestion" : "suggestions") waiting\(rules)") }
            propTab = 0
            await load()
        } catch {
            mail.show("Sweep stopped: \(error.localizedDescription)")
        }
    }

    private func loadHistory() async {
        let q = app.account.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
        let h: ProposalList? = try? await APIClient.shared.get("/api/proposals?history=1&account=\(q)")
        history = h?.proposals ?? []
    }

    /// The proposal as the server has it now: open ones stay, decided ones leave for History.
    private func put(_ p: Proposal) {
        if p.status == "open" { proposals = proposals?.map { $0.id == p.id ? p : $0 } } else {
            proposals = proposals?.filter { $0.id != p.id }
            history = nil
            historyCount += 1
        }
    }

    private struct Edit: Encodable {
        var included: Bool?
        var action: String?
        var when: String?
        var label: String?
        var body: String?
        var someday = false // Remind me someday is `at: null`, which has to be written out
        func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: K.self)
            try c.encodeIfPresent(included, forKey: .included)
            try c.encodeIfPresent(action, forKey: .action)
            try c.encodeIfPresent(when, forKey: .when)
            try c.encodeIfPresent(label, forKey: .label)
            try c.encodeIfPresent(body, forKey: .body)
            if someday { try c.encodeNil(forKey: .at) }
        }
        enum K: String, CodingKey { case included, action, when, label, body, at }
    }

    /// One item before approving: its switch, its action, the reminder's time, the label or the reply.
    private func edit(_ p: Proposal, _ it: Proposal.Item, _ change: [String: Any]) async {
        struct R: Codable { var proposal: Proposal }
        if mail.lookOnly { return mail.show("Look-only mode: nothing changed") }
        if let on = change["included"] as? Bool {
            proposals = proposals?.map { q in
                guard q.id == p.id else { return q }
                var q = q
                q.items = q.items.map { x in var x = x; if x.id == it.id { x.included = on }; return x }
                return q
            }
        }
        var w = change["when"] as? String
        let someday = w == "someday"
        if someday { w = nil }
        let e = Edit(included: change["included"] as? Bool, action: change["action"] as? String, when: w, label: change["label"] as? String, body: change["body"] as? String, someday: someday)
        do {
            let r: R = try await APIClient.shared.post("/api/proposals/\(p.id)/items/\(it.id)", e, method: "PATCH")
            put(r.proposal)
            Haptics.tap()
        } catch {
            mail.show(error.localizedDescription)
            await load()
        }
    }

    private func remove(_ p: Proposal, _ it: Proposal.Item) async {
        struct R: Codable { var proposal: Proposal }
        if mail.lookOnly { return mail.show("Look-only mode: nothing changed") }
        Haptics.tap() // at the tap; the server answers after
        do {
            let r: R = try await APIClient.shared.delete("/api/proposals/\(p.id)/items/\(it.id)?via=iphone")
            put(r.proposal)
            mail.show(r.proposal.status == "open" ? "Removed from the batch" : "Removed · nothing left in this batch")
        } catch {
            mail.show(error.localizedDescription)
        }
    }

    private struct Decide: Encodable {
        var approve: String?
        var dismiss: String?
        var via = "iphone"
    }

    /// Approve runs the items that are on (the rest are turned down); Turn down all dismisses the batch.
    private func decideProposal(_ p: Proposal, approveOn: Bool) async {
        struct R: Codable { var proposal: Proposal; var applied: [String] }
        if mail.lookOnly { return mail.show("Look-only mode: nothing changed") }
        Haptics.tap() // at the tap; the server answers after
        do {
            let r: R = try await APIClient.shared.post("/api/proposals/\(p.id)", approveOn ? Decide(approve: "on") : Decide(dismiss: "all"))
            put(r.proposal)
            let replies = r.proposal.items.filter { $0.action == "reply" && r.applied.contains($0.id) }.count
            mail.show(approveOn ? "Approved \(r.applied.count)\(replies > 0 ? " · \(replies) in Agent drafts" : "")" : "Turned down · moved to History")
            await app.refreshPending()
            if replies > 0 { let q: QueueList? = try? await APIClient.shared.get("/api/pending?queue=1"); if let q { items = q.items } }
        } catch {
            mail.show(error.localizedDescription)
        }
    }

    /// The normal composer on the item's Gmail draft, in the inbox it was written in.
    private func open(_ it: QueueItem) async {
        guard it.open || it.status == "scheduled" else { return mail.show("\(it.agent)'s draft: \(it.statusLine.lowercased())") }
        struct R: Codable { var item: QueueItem }
        do {
            // One the owner scheduled comes off the schedule while it is open; closing puts it back.
            var scheduledAt: Date?
            if it.status == "scheduled", let sc = it.result?.scheduled {
                let _: OK = try await APIClient.shared.delete("/api/scheduled/\(sc.id)?edit=1", account: it.account, busy: true)
                scheduledAt = Date(timeIntervalSince1970: sc.at / 1000)
                if it.account == app.account { mail.scheduledCount = max(0, mail.scheduledCount - 1) }
            }
            let fresh: R = try await APIClient.shared.get("/api/pending/\(it.id)?open=1", busy: true)
            guard let draftId = fresh.item.draftId else { return mail.show("This draft has no Gmail draft to open") }
            let d: DraftData = try await APIClient.shared.get("/api/drafts/\(draftId)", account: fresh.item.account, busy: true)
            var draft = ComposeDraft(draft: d, id: draftId)
            draft.review = .init(id: it.id, agent: it.agent, kind: it.kind, account: fresh.item.account, status: fresh.item.status, version: fresh.item.version ?? 1, revisedAfter: fresh.item.revisedAfter)
            draft.scheduledAt = scheduledAt
            // The composer is presented from the root, once this sheet has gone.
            dismiss()
            try? await Task.sleep(for: .milliseconds(450))
            router.compose = draft
        } catch {
            let r: R? = try? await APIClient.shared.get("/api/pending/\(it.id)?check=1")
            mail.show(r.map { $0.item.open ? error.localizedDescription : "That draft was \($0.item.status == "sent" ? "sent" : "deleted") outside \(Brand.name)" } ?? error.localizedDescription)
            await load()
        }
    }

    private func decide(_ it: QueueItem, _ decision: String, note: String = "") async {
        struct R: Codable { var item: QueueItem }
        if mail.lookOnly { return mail.show("Look-only mode: nothing changed") }
        Haptics.tap() // at the tap; the server answers after
        do {
            let r: R = try await APIClient.shared.post("/api/pending/\(it.id)", ["decision": decision, "note": note])
            items = items?.map { $0.id == it.id ? r.item : $0 }
            mail.show(decision == "return" ? "Sent back to \(it.agent)" : "Discarded \(it.agent)'s draft")
            await app.refreshPending()
        } catch {
            mail.show(error.localizedDescription)
        }
    }
}

// MARK: Web screens

/// The web app in a sheet, for the screens that are not native yet. Signed in with the same cookie.
struct WebScreen: View {
    let page: WebPage
    @Environment(\.dismiss) private var dismiss
    @Environment(Router.self) private var router

    var body: some View {
        NavigationStack {
            WebPageView(url: page.url) { router.open($0) }
                .ignoresSafeArea(edges: .bottom)
                .background(Brand.cream)
                .navigationTitle(page.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Done") { dismiss() }
                    }
                }
        }
    }
}

struct WebPageView: UIViewRepresentable {
    let url: URL
    var onOutside: (URL) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onOutside) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.applicationNameForUserAgent = "Version/26.0 Mobile/15E148 Safari/604.1 SterlingMailApp/2.0"
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.isOpaque = false
        web.backgroundColor = UIColor(named: "Cream")
        web.load(URLRequest(url: url))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        let onOutside: (URL) -> Void
        init(_ f: @escaping (URL) -> Void) { onOutside = f }
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            guard let u = action.request.url else { return decisionHandler(.allow) }
            let ours = u.absoluteString.hasPrefix(APIClient.origin.absoluteString) || u.scheme == "about" || u.scheme == "blob" || u.scheme == "data"
            if ours || action.targetFrame?.isMainFrame == false { return decisionHandler(.allow) }
            decisionHandler(.cancel)
            onOutside(u)
        }
    }
}

/// Auto triage settings (web: Agent proposals → Auto triage…): per inbox on/off, how often, which
/// model, Run now. Each pass writes one batch to Agent proposals; nothing happens until the owner approves.
struct AutoTriageView: View {
    @Environment(MailStore.self) private var mail
    @Environment(\.dismiss) private var dismiss
    @State private var data: TriageData?
    @State private var running: String?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Reads new Inbox mail and suggests Done, Unsubscribe, Reply, Remind me, Star or Label, each with a reason. Nothing happens until you approve; replies are only drafts.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                if let data {
                    ForEach(data.inboxes) { s in
                        Section(s.account) {
                            Toggle("Auto triage", isOn: Binding(get: { s.enabled }, set: { v in Task { await save(s.account, ["enabled": v]) } }))
                            Picker("How often", selection: Binding(get: { s.everyHours }, set: { v in Task { await save(s.account, ["everyHours": v]) } })) {
                                ForEach(data.frequencies, id: \.hours) { f in Text(f.label).tag(f.hours) }
                            }
                            Picker("Model", selection: Binding(get: { s.model }, set: { v in Task { await save(s.account, ["model": v]) } })) {
                                ForEach(data.models, id: \.id) { m in Text(m.label).tag(m.id) }
                            }
                            if let m = data.models.first(where: { $0.id == s.model }) {
                                Text(m.ai ? "\(m.note) · up to \(cost(m, perDay: data.frequencies.first { $0.hours == s.everyHours }?.perDay ?? 1)) a month" : m.note)
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            if let why = data.waiting?[s.account] {
                                Text(why).font(.caption).foregroundStyle(.red)
                            }
                            if let r = s.lastResult {
                                Text("Last run \(Fmt.list(r.at)) · \(r.model) · " + (r.error.map { "stopped: \($0)" } ?? (r.candidates == 0 ? "no new mail" : "\(r.candidates) new, \(r.items) suggestions")))
                                    .font(.caption).foregroundStyle(r.error == nil ? Color.secondary : Color.red)
                            }
                            Button(running == s.account ? "Running…" : "Run now") { Task { await run(s.account) } }
                                .disabled(running != nil || s.model == "agent")
                        }
                    }
                } else if let error {
                    Text(error).foregroundStyle(.red)
                } else {
                    ProgressView()
                }
            }
            .navigationTitle("Auto triage")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .task { await load() }
        }
    }

    private func cost(_ m: TriageModel, perDay: Int) -> String {
        // Same estimate as the web (lib/autotriage.ts RUN_TOKENS): 14k in, 3k out per run.
        let perRun = (14_000 * m.inPerM + 3_000 * m.outPerM) / 1_000_000
        let month = perRun * Double(perDay) * 30
        return month < 1 ? "\(Int((month * 100).rounded()))¢" : String(format: "$%.2f", month)
    }

    private func load() async {
        do { data = try await APIClient.shared.get("/api/autotriage") } catch { self.error = error.localizedDescription }
    }

    private struct Patch: Encodable { var account: String; var enabled: Bool?; var everyHours: Int?; var model: String? }

    private func save(_ account: String, _ change: [String: Any]) async {
        struct R: Codable { var inboxes: [TriageInbox]; var waiting: [String: String]? }
        if mail.lookOnly { return mail.show("Look-only mode: nothing changed") }
        do {
            let r: R = try await APIClient.shared.post("/api/autotriage", Patch(account: account, enabled: change["enabled"] as? Bool, everyHours: change["everyHours"] as? Int, model: change["model"] as? String))
            data?.inboxes = r.inboxes
            data?.waiting = r.waiting
        } catch {
            mail.show(error.localizedDescription)
        }
    }

    private func run(_ account: String) async {
        struct R: Codable { var result: TriageInbox.Run }
        if mail.lookOnly { return mail.show("Look-only mode: nothing changed") }
        running = account
        defer { running = nil }
        do {
            let r: R = try await APIClient.shared.post("/api/autotriage/run", ["account": account])
            mail.show(r.result.error.map { "Auto triage stopped: \($0)" } ?? (r.result.items > 0 ? "Auto triage: \(r.result.items) suggestions waiting" : r.result.candidates > 0 ? "Auto triage: nothing to suggest" : "Auto triage: no new mail"))
            await load()
        } catch {
            mail.show(error.localizedDescription)
        }
    }
}
