// The composer as an iOS sheet: × keeps the draft, Send top right. From (with several inboxes),
// To / Cc / Bcc bubbles, Subject, the body, files, the signature behind •••, and a keyboard toolbar
// with Draft for me, snippets, bold / italic / link, attach (Photos, camera, Files), Remind me and read status.
// Saves to Gmail Drafts as you type.
import PhotosUI
import SwiftUI

struct ComposerView: View {
    @Environment(AppModel.self) private var app
    @Environment(MailStore.self) private var mail
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss
    let draft: ComposeDraft

    @State private var from = ""
    @State private var to: [Person] = []
    @State private var cc: [Person] = []
    @State private var bcc: [Person] = []
    @State private var toText = ""
    @State private var ccText = ""
    @State private var bccText = ""
    @State private var subject = ""
    @State private var showCc = false
    @State private var track = true
    @State private var withSignature = true
    @State private var signature: String?
    @State private var showSignature = false
    @State private var remind: OutgoingMail.Remind?
    @State private var remindSheet = false
    /// Send later (UI.14): the sheet, and the time it had when it was opened from the schedule.
    @State private var laterSheet = false
    @State private var keepAt: Date?
    @State private var linkPrompt = false
    @State private var linkText = ""
    @State private var discardAsk = false
    @State private var sending = false
    @State private var sendError: String?
    @State private var draftId: String?
    @State private var aiDraftRunId: String?
    @State private var snippetIds: [String] = []
    @State private var saveTask: Task<Void, Never>?
    @State private var dirty = false
    @State private var finished = false
    @State private var body_ = RichTextController()
    @State private var files = ComposerFiles()
    @State private var photosOpen = false
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var cameraOpen = false
    @State private var filesOpen = false
    @State private var sendBackAsk = false
    @State private var sendBackNote = ""
    @State private var drafting = false
    /// A worker on an always-on Mac is writing it (lib/jobs.ts): its name, for "Mac mini is writing…".
    @State private var writer: String?
    @State private var drafted: VoiceDraft?
    @State private var draftTask: Task<Void, Never>?
    @State private var draftError: String?
    @State private var draftNotes = ""
    @State private var placeholderAlert: [String]?
    @FocusState private var focus: Field?

    /// Draft for me is waiting on the server (here) or on a Mac app writing it with Claude Code.

    enum Field: Hashable { case to, cc, bcc, subject }

    private var bodyHasSignature: Bool { draft.html.contains("gmail_signature") }
    private var everyone: (to: [Person], cc: [Person], bcc: [Person]) {
        func all(_ list: [Person], _ typed: String) -> [Person] {
            list + parsePeople(typed).filter { p in validEmail(p.email) && !list.contains { $0.id == p.id } }
        }
        return (all(to, toText), all(cc, ccText), all(bcc, bccText))
    }
    private var canSend: Bool { let e = everyone; return !(e.to.isEmpty && e.cc.isEmpty && e.bcc.isEmpty) && !sending }
    private var isEmpty: Bool { everyone.to.isEmpty && subject.trimmingCharacters(in: .whitespaces).isEmpty && body_.isEmpty && files.isEmpty }

    /// People from the mail already loaded, for suggestions.
    private var known: [Person] {
        var seen = Set<String>()
        var out: [Person] = []
        let mine = app.myAddresses
        for p in mail.threads.flatMap(\.participants) where !mine.contains(p.id) && p.email.contains("@") && seen.insert(p.id).inserted {
            out.append(p)
        }
        return out
    }

    var body: some View {
        NavigationStack {
            composerScroll
            .scrollDismissesKeyboard(.interactively)
            .background(Brand.cream)
            .navigationTitle(draft.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        close()
                    } label: {
                        Image(systemName: "xmark")
                    }
                    .accessibilityLabel("Close and keep draft")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Toggle(isOn: $track) { Label("Read status", systemImage: "checkmark.message") }
                        if !bodyHasSignature {
                            Toggle(isOn: $withSignature) { Label("Signature", systemImage: "signature") }
                        }
                        Button { remindSheet = true } label: { Label("Remind me…", systemImage: "clock") }
                        if let review = draft.review {
                            Button { sendBackAsk = true } label: { Label("Send back to \(review.agent)…", systemImage: "arrowshape.turn.up.left") }
                        }
                        Divider()
                        Button(role: .destructive) { discardAsk = true } label: { Label("Discard Draft", systemImage: "trash") }
                    } label: {
                        Image(systemName: "ellipsis")
                    }
                }
                // Send later, an agent's draft included.
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        laterSheet = true
                    } label: {
                        Image(systemName: keepAt == nil ? "calendar" : "calendar.badge.clock")
                    }
                    .disabled(!canSend)
                    .accessibilityLabel("Send later")
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await send() }
                    } label: {
                        if sending { ProgressView() } else { Image(systemName: "arrow.up") }
                    }
                    .buttonStyle(.glassProminent)
                    .disabled(!canSend)
                    .accessibilityLabel("Send")
                }
            }
            .safeAreaInset(edge: .bottom) { formatBar }
            .alert("Add a link", isPresented: $linkPrompt) {
                TextField("https://", text: $linkText)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                Button("Cancel", role: .cancel) {}
                Button("Add") { body_.link(linkText) }
            } message: {
                Text("Select words first to put the link on them.")
            }
            .alert("Not sent", isPresented: Binding(get: { sendError != nil }, set: { if !$0 { sendError = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(sendError ?? "")
            }
            .alert("Send back to \(draft.review?.agent ?? "the agent")", isPresented: $sendBackAsk) {
                TextField("What should change?", text: $sendBackNote)
                Button("Cancel", role: .cancel) {}
                Button("Send back") { Task { await sendBack() } }
            } message: {
                Text("Your edits so far are kept. The agent sees your note and can revise; nothing is sent.")
            }
            .alert("Couldn't draft it", isPresented: Binding(get: { draftError != nil }, set: { if !$0 { draftError = nil } })) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(draftError ?? "")
            }
            .confirmationDialog("Discard this draft?", isPresented: $discardAsk, titleVisibility: .visible) {
                Button("Discard Draft", role: .destructive) { Task { await discard() } }
            }
            .sheet(isPresented: $remindSheet) {
                RemindSheet(draftChoice: $remind)
            }
            .sheet(isPresented: $laterSheet) {
                SendLaterSheet(current: keepAt) { at in Task { await schedule(at) } }
            }
            .photosPicker(isPresented: $photosOpen, selection: $photoItems, maxSelectionCount: 10, matching: .any(of: [.images, .videos]))
            .onChange(of: photoItems) { _, picked in
                guard !picked.isEmpty else { return }
                photoItems = []
                Task { await files.add(photos: picked, onError: fileError, onReady: touch) }
            }
            .fileImporter(isPresented: $filesOpen, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
                if case let .success(urls) = result { files.add(files: urls, onError: fileError, onReady: touch) }
            }
            .fullScreenCover(isPresented: $cameraOpen) {
                CameraPicker { image in files.add(camera: image, onError: fileError, onReady: touch) }
                    .ignoresSafeArea()
            }
            .alert("Unfilled placeholders", isPresented: Binding(get: { placeholderAlert != nil }, set: { if !$0 { placeholderAlert = nil } })) {
                Button("Review", role: .cancel) { placeholderAlert = nil }
                Button("Send anyway") {
                    placeholderAlert = nil
                    Task { await send(forcePlaceholders: true) }
                }
            } message: {
                Text("This draft still contains: \((placeholderAlert ?? []).joined(separator: " · "))")
            }
        }
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(sending)
        .onAppear(perform: setUp)
        .onDisappear {
            draftTask?.cancel()
            // Pulled down without × or Send: keep it (one opened from the schedule goes back on it).
            if !finished {
                if let at = keepAt, at > .now, !isEmpty, canSend, !mail.lookOnly {
                    finished = true
                    scheduleInBackground(payload(), at)
                } else {
                    saveInBackground()
                }
            }
        }
    }

    private var composerScroll: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                banners
                if app.accounts.count > 1 {
                    fromRow
                    Divider()
                }
                recipientFields
                HStack(spacing: 8) {
                    Text("Subject").foregroundStyle(.secondary)
                    TextField("", text: $subject)
                        .focused($focus, equals: .subject)
                        .submitLabel(.next)
                        .onSubmit { body_.focus() }
                        .onChange(of: subject) { _, _ in touch() }
                }
                .padding(.vertical, 12)
                Divider()
                RichTextEditor(controller: body_, initialHTML: draft.html)
                    .overlay(alignment: .topLeading) {
                        if body_.isEmpty {
                            Text("Write, or tap ✨ to draft it in your voice")
                                .foregroundStyle(.tertiary)
                                .allowsHitTesting(false)
                        }
                    }
                    .padding(.vertical, 14)
                    .opacity(drafting ? 0.45 : 1)
                if let drafted { draftedNote(drafted) }
                if !files.isEmpty {
                    FileChips(files: files)
                        .padding(.bottom, 12)
                }
                signatureSection
                if draft.quoteHtml != nil {
                    Label(draft.mode == .forward ? "Forwarded message included" : "Quoted message included", systemImage: "text.quote")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .padding(.top, 8)
                }
                HStack(spacing: 10) {
                    draftButton
                    Button {
                        remindSheet = true
                    } label: {
                        Label(remindLabel, systemImage: "clock")
                            .font(.footnote.weight(.medium))
                    }
                    .tint(remind != nil && remind?.off != true ? .orange : .secondary)
                }
                .padding(.top, 14)
            }
            .padding(.horizontal, 16)
        }
    }

    private func focusBinding(_ f: Field) -> FocusState<Bool>.Binding {
        switch f {
        case .to: $focusTo
        case .cc: $focusCc
        default: $focusBcc
        }
    }
    @FocusState private var focusTo: Bool
    @FocusState private var focusCc: Bool
    @FocusState private var focusBcc: Bool

    /// Snippets, bold, italic, link, Remind me and read status, riding above the keyboard.
    private var formatBar: some View {
        HStack(spacing: 0) {
            Button { draftForMe() } label: {
                Group {
                    if drafting { ProgressView().controlSize(.small) } else { Image(systemName: "sparkles") }
                }
                .frame(width: 40, height: 36).contentShape(Rectangle())
            }
            .disabled(drafting)
            .accessibilityLabel("Draft for me in your voice")
            snippetMenu
            barButton("bold", "Bold") { body_.toggle(.traitBold) }
            barButton("italic", "Italic") { body_.toggle(.traitItalic) }
            barButton("link", "Add link") { linkText = ""; linkPrompt = true }
            attachMenu
            Spacer(minLength: 4)
            barButton(remind != nil && remind?.off != true ? "clock.badge.checkmark" : "clock", "Remind me") { remindSheet = true }
            barButton(track ? "checkmark.message.fill" : "checkmark.message", track ? "Read status on" : "Read status off") {
                track.toggle()
                Haptics.select()
                mail.show(track ? "Read status on for this email" : "Read status off for this email")
            }
        }
        // Plain icons in one capsule. Newer iOS (26.6) draws each button in a glass
        // container as its own large pill, which pushed the bar, and with it the whole sheet, wider
        // than the screen. The bar is also held to the screen's width whatever its buttons ask for.
        .buttonStyle(.plain)
        .menuStyle(.button)
        .menuIndicator(.hidden)
        .foregroundStyle(Brand.green)
        .font(.body)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .padding(.horizontal, 8)
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity)
        .glassEffect(.regular, in: Capsule())
        .padding(.horizontal, 12)
        .padding(.bottom, 6)
    }

    private func barButton(_ symbol: String, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).frame(width: 40, height: 36).contentShape(Rectangle())
        }
        .accessibilityLabel(label)
    }

    /// Attach: the same three ways iOS offers everywhere.
    private var attachMenu: some View {
        Menu {
            Button { photosOpen = true } label: { Label("Photo Library", systemImage: "photo.on.rectangle") }
            if CameraPicker.available {
                Button { cameraOpen = true } label: { Label("Take Photo", systemImage: "camera") }
            }
            Button { filesOpen = true } label: { Label("Choose File", systemImage: "folder") }
        } label: {
            Image(systemName: "paperclip").frame(width: 40, height: 36).contentShape(Rectangle())
        }
        .accessibilityLabel("Attach")
    }

    private func fileError(_ text: String) {
        Haptics.warn()
        mail.show(text)
    }

    /// To, and Cc and Bcc once shown; bubbles can be dragged between them (roadmap UI.16).
    @ViewBuilder private var recipientFields: some View {
        RecipientField(label: "To", people: $to, text: $toText, suggestions: known, trailing: showCc ? nil : AnyView(ccButton), onChange: touch, onLift: lifted, onDrop: { drop($0, on: .to) }, moveTargets: ["Cc", "Bcc"], onMove: moved, focused: focusBinding(.to))
        Divider()
        if showCc {
            RecipientField(label: "Cc", people: $cc, text: $ccText, suggestions: known, onChange: touch, onLift: lifted, onDrop: { drop($0, on: .cc) }, moveTargets: ["To", "Bcc"], onMove: moved, focused: focusBinding(.cc))
            Divider()
            RecipientField(label: "Bcc", people: $bcc, text: $bccText, suggestions: known, onChange: touch, onLift: lifted, onDrop: { drop($0, on: .bcc) }, moveTargets: ["To", "Cc"], onMove: moved, focused: focusBinding(.bcc))
            Divider()
        }
    }

    /// A bubble held to be dragged: Cc and Bcc show, so it can go there.
    private func lifted() {
        guard !showCc else { return }
        withAnimation(.snappy) { showCc = true }
    }

    /// People dropped on To, Cc or Bcc move there: out of the other two, added at the end unless they
    /// are already in it (lib/recipient.ts moveRecipient, without the place in the list).
    private func drop(_ dropped: [Person], on field: Field) {
        let known = to + cc + bcc
        var lists: [Field: [Person]] = [.to: to, .cc: cc, .bcc: bcc]
        for d in dropped {
            let p = known.first { $0.id == d.id } ?? d
            for f in [Field.to, .cc, .bcc] where f != field { lists[f]?.removeAll { $0.id == p.id } }
            if lists[field]?.contains(where: { $0.id == p.id }) == false { lists[field]?.append(p) }
        }
        let (t, c, b) = (lists[.to] ?? [], lists[.cc] ?? [], lists[.bcc] ?? [])
        guard t != to || c != cc || b != bcc else { return }
        withAnimation(.snappy) {
            to = t
            cc = c
            bcc = b
            if field != .to { showCc = true }
        }
        Haptics.select()
        touch()
    }

    /// "Move to …" from a bubble's actions.
    private func moved(_ p: Person, _ to: String) {
        drop([p], on: to == "To" ? .to : to == "Cc" ? .cc : .bcc)
    }

    private var ccButton: some View {
        Button("Cc/Bcc") { withAnimation(.snappy) { showCc = true } }
            .font(.footnote.weight(.medium))
    }

    private var fromRow: some View {
        HStack(spacing: 8) {
            Text("From").foregroundStyle(.secondary)
            Menu {
                ForEach(app.accounts) { a in
                    Button { from = a.email; files.account = a.email; loadSignature() } label: {
                        if a.email == from { Label(a.email, systemImage: "checkmark") } else { Text(a.email) }
                    }
                }
            } label: {
                HStack(spacing: 4) {
                    Text(from).lineLimit(1)
                    Image(systemName: "chevron.up.chevron.down").font(.caption2)
                }
            }
            .disabled(draft.threadId != nil) // a reply goes from the inbox it is in
            Spacer()
        }
        .padding(.vertical, 12)
    }

    @ViewBuilder
    private var signatureSection: some View {
        if !bodyHasSignature, let signature {
            if signature.isEmpty {
                Text("No signature for this inbox").font(.footnote).foregroundStyle(.tertiary)
            } else if withSignature {
                VStack(alignment: .leading, spacing: 6) {
                    Button {
                        withAnimation(.snappy) { showSignature.toggle() }
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(.footnote.weight(.bold))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 4)
                            .background(.quaternary, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
                    .accessibilityLabel(showSignature ? "Hide signature" : "Show signature")
                    if showSignature {
                        EmailBody(html: signature)
                        Button("Leave it off this email") { withSignature = false }.font(.footnote)
                    }
                }
            } else {
                Button("Add signature") { withSignature = true }.font(.footnote)
            }
        }
    }

    private var snippetMenu: some View {
        Menu {
            if app.snippets.isEmpty {
                Text("No snippets yet")
            }
            ForEach(app.snippets) { s in
                Button {
                    let first = everyone.to.first
                    body_.insertHTML(fillVariables(s.bodyHtml, first))
                    if subject.trimmingCharacters(in: .whitespaces).isEmpty, !s.subject.isEmpty { subject = fillVariables(s.subject, first) }
                    if !snippetIds.contains(s.id) { snippetIds.append(s.id) }
                    Haptics.select()
                } label: {
                    Text(s.name)
                    Text(s.bodyHtml.replacingOccurrences(of: "<[^>]+>", with: " ", options: .regularExpression).prefix(60))
                }
            }
        } label: {
            Image(systemName: "curlybraces").frame(width: 40, height: 36).contentShape(Rectangle())
        }
        .accessibilityLabel("Snippets")
    }

    // MARK: Draft for me

    private var draftButton: some View {
        Button { draftForMe() } label: {
            Label(drafting ? (writer.map { "\($0) is writing…" } ?? "Writing…") : "Draft for me", systemImage: "sparkles")
                .font(.footnote.weight(.semibold))
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(Brand.green.opacity(0.12), in: Capsule())
        }
        .buttonStyle(.plain)
        .foregroundStyle(Brand.green)
        .disabled(drafting)
        .accessibilityHint("Writes the email in your voice. What you typed is used as notes.")
    }

    private func draftedNote(_ d: VoiceDraft) -> some View {
        let label = d.model == "demo" ? "Demo voice writer" : (d.model ?? "Claude")
        return VStack(alignment: .leading, spacing: 8) {
            Text("Drafted in your voice by \(label)\(d.usedVoice == true ? "" : " (no voice guide yet)").")
            if let unsure = d.unsure, !unsure.isEmpty {
                Text("Fill in: \(unsure.joined(separator: " · "))").foregroundStyle(.primary)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    refineChip("Shorter", "Make it noticeably shorter and tighter.")
                    refineChip("Warmer", "Make the tone warmer and friendlier.")
                    refineChip("More direct", "Make it more direct and crisp.")
                    refineChip("Regenerate", "Write a fresh alternative version.")
                }
            }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .padding(.bottom, 10)
    }

    private func refineChip(_ title: String, _ steer: String) -> some View {
        Button(title) { draftForMe(steer: steer) }
            .font(.caption.weight(.medium))
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(Brand.green.opacity(0.1), in: Capsule())
            .foregroundStyle(Brand.green)
            .disabled(drafting)
    }

    /// Writes the email in the owner's voice (app/api/voice/draft), the body so far going in as notes. The
    /// draft replaces the body as one Undo step and is saved like anything typed. Never sends. When a
    /// worker on an always-on Mac writes it, the server answers with a job and this waits on it
    /// (app/api/jobs/[id], 25 s per request, under the 30 s request timeout). Where the server has no
    /// writer (no worker online, no API key) it says so, naming the worker.
    private func draftForMe(steer: String? = nil) {
        guard !drafting else { return }
        let e = everyone
        let current = body_.plainText.trimmingCharacters(in: .whitespacesAndNewlines)
        if steer == nil { draftNotes = current }
        let notes: String
        if let steer {
            notes = [draftNotes, "Adjustment: \(steer)"].filter { !$0.isEmpty }.joined(separator: "\n\n")
        } else {
            notes = current
        }
        if draft.threadId == nil && e.to.isEmpty && notes.isEmpty {
            Haptics.warn()
            return draftError = "Add who it's to, or a few words on what to say, first."
        }
        let ask = VoiceAsk(mode: draft.voiceMode, threadId: draft.threadId, to: e.to + e.cc, subject: subject, notes: notes)
        let inbox = from
        drafting = true
        Haptics.tap()
        draftTask = Task {
            defer { drafting = false; writer = nil }
            do {
                var d: VoiceDraft = try await APIClient.shared.post("/api/voice/draft", ask, account: inbox)
                if let job = d.job {
                    d = try await waitForWorker(job: job, worker: d.worker ?? "Your worker", account: inbox, runId: d.runId)
                }
                guard !Task.isCancelled, !finished, let text = d.text, !text.isEmpty else { return }
                body_.replaceAll(text: text)
                aiDraftRunId = d.aiDraftRunId
                drafted = d
                Haptics.success()
                saveTask?.cancel()
                dirty = true
                await saveDraft()
            } catch is CancellationError {
            } catch {
                guard !Task.isCancelled, !finished else { return }
                Haptics.warn()
                draftError = error.localizedDescription
            }
        }
    }

    /// The long wait on a worker's job, up to 3 minutes.
    private func waitForWorker(job: String, worker: String, account: String, runId: String?) async throws -> VoiceDraft {
        writer = worker
        let until = Date().addingTimeInterval(180)
        let path = "/api/jobs/\(job.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? job)?wait=25"
        while Date() < until {
            try Task.checkCancellation()
            let j: WorkerJob = try await APIClient.shared.get(path, account: account)
            if j.status == "done", var d = j.result {
                d.aiDraftRunId = runId
                return d
            }
            if j.status == "failed" { throw APIError(status: 503, message: "\(worker) couldn't write it: \(j.error ?? "it stopped")") }
            try await Task.sleep(for: .milliseconds(500))
        }
        throw APIError(status: 504, message: "\(worker) is taking over 3 minutes; try again.")
    }

    /// Bracketed placeholders Draft for me inserts when a detail needs confirmation (mirrors lib/voice.ts findPlaceholders).
    private func unfilledPlaceholders(in text: String) -> [String] {
        guard let re = try? NSRegularExpression(pattern: "\\[[^\\[\\]\\n]{2,48}\\]") else { return [] }
        let ns = text as NSString
        var seen = Set<String>()
        var out: [String] = []
        for m in re.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            let raw = ns.substring(with: m.range)
            let inner = String(raw.dropFirst().dropLast()).trimmingCharacters(in: .whitespaces)
            if inner.isEmpty || inner.allSatisfy(\.isNumber) || inner.lowercased().hasPrefix("http://") || inner.lowercased().hasPrefix("https://") { continue }
            let key = raw.lowercased()
            if seen.insert(key).inserted {
                out.append(raw)
                if out.count >= 6 { break }
            }
        }
        return out
    }

    private var remindLabel: String {
        if remind?.off == true { return "No reminder" }
        if let r = remind { return "\(r.at == nil ? "Someday" : Remind.when(r.at?.asDate))\(r.condition == "no_reply" ? " if no reply" : "")" }
        let s = app.reminderSettings
        let auto = s.auto == "external" || (s.auto == "follow_up" && Remind.needsFollowUp(body_.plainText))
        return auto ? "Auto: \(Remind.when(Remind.defaultAt(s)))" : "Remind me"
    }

    // MARK: lifecycle

    private func setUp() {
        guard from.isEmpty else { return }
        // An agent's draft stays in the inbox it was written in.
        from = draft.review?.account ?? app.account
        to = draft.to
        cc = draft.cc
        bcc = draft.bcc
        subject = draft.subject
        showCc = !draft.cc.isEmpty || !draft.bcc.isEmpty
        draftId = draft.draftId
        keepAt = draft.scheduledAt
        // An email whose send failed comes back here with the reason.
        if let e = draft.sendError { sendError = e }
        files.account = from
        files.start(with: draft.attachments)
        body_.onChange = touch
        loadSignature()
        // Replies start in the body; new mail starts in To (or Subject when To is filled).
        Task {
            try? await Task.sleep(for: .milliseconds(450))
            if draft.mode == .reply || draft.mode == .replyAll || (draft.mode == .draft && !draft.to.isEmpty) {
                body_.focus()
            } else if !to.isEmpty {
                focus = .subject
            } else {
                focusTo = true
            }
        }
    }

    private func loadSignature() {
        Task {
            let s: Signature? = try? await APIClient.shared.get("/api/signature", account: from)
            signature = s?.html ?? ""
        }
    }

    private func payload() -> OutgoingMail {
        let e = everyone
        return OutgoingMail(
            to: e.to, cc: e.cc, bcc: e.bcc, subject: subject, html: body_.html,
            quoteHtml: draft.quoteHtml, threadId: draft.threadId, inReplyTo: draft.inReplyTo, references: draft.references,
            snippetIds: snippetIds, draftId: draftId, aiDraftRunId: aiDraftRunId, track: track, withSignature: withSignature && !bodyHasSignature,
            remind: remind, tz: TimeZone.current.identifier, attachments: files.ready)
    }

    /// Autosave a few seconds after typing stops.
    private func touch() {
        dirty = true
        saveTask?.cancel()
        saveTask = Task {
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled else { return }
            await saveDraft()
        }
    }

    private func saveDraft() async {
        guard dirty, !isEmpty, !finished, !mail.lookOnly else { return }
        dirty = false
        struct R: Codable { var draftId: String; var attachments: [OutgoingFile]? }
        if let r: R = try? await APIClient.shared.post("/api/drafts", payload(), account: from, busy: false) {
            draftId = r.draftId
            // Saved drafts hold their files in Gmail now; the uploads are gone.
            files.moved(r.attachments ?? [])
        }
    }

    private func saveInBackground() {
        saveTask?.cancel()
        guard !isEmpty, !mail.lookOnly else { return }
        var p = payload()
        let inbox = from
        let files = files
        let saving = saveTask
        finished = true
        Task {
            do {
                // Files still uploading go into the draft once they're up.
                await saving?.value
                await files.waitForUploads()
                p.attachments = files.ready
                p.draftId = draftId ?? p.draftId
                let _: Empty = try await APIClient.shared.post("/api/drafts", p, account: inbox)
                mail.show("Draft saved")
            } catch {
                mail.show("Draft not saved: \(error.localizedDescription)")
            }
        }
    }

    private func close() {
        // Opened from the schedule: closing puts it back on it for the same time.
        if let at = keepAt, !isEmpty {
            if at > .now && canSend && files.failed == nil {
                Task { await schedule(at) }
                return
            }
            mail.show(at > .now ? "Not scheduled (no recipient): saved to Drafts" : "Its scheduled time passed while it was open: saved to Drafts")
        }
        saveInBackground()
        finished = true
        dismiss()
    }

    /// An agent's draft (review) or an email opened from the schedule, above the fields.
    @ViewBuilder private var banners: some View {
        if let review = draft.review {
            reviewBanner(review)
        }
        if let keepAt {
            scheduledBanner(keepAt)
        }
    }

    /// "Scheduled for Friday, 3:00 PM", with Change and Don't schedule.
    private func scheduledBanner(_ at: Date) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "calendar.badge.clock")
            Text("Scheduled for \(SendLater.text(at)). Closing keeps it scheduled.")
                .font(.footnote)
                .lineLimit(2)
            Spacer(minLength: 4)
            Menu {
                Button { laterSheet = true } label: { Label("Change time", systemImage: "calendar") }
                Button(role: .destructive) {
                    keepAt = nil
                    mail.show(draft.review == nil ? "Not scheduled: it stays in Drafts" : "Not scheduled: it waits in Agent drafts")
                } label: { Label("Don't schedule", systemImage: "calendar.badge.minus") }
            } label: {
                Text("Change").font(.footnote.weight(.semibold))
            }
        }
        .foregroundStyle(Brand.green)
        .padding(.vertical, 8)
        .padding(.horizontal, 10)
        .background(Brand.green.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
        .padding(.top, 8)
        .padding(.bottom, 4)
    }

    /// Send later: the same checks as Send, then closes at once and schedules it in the background
    /// (POST /api/scheduled saves it as a draft; the server sends it at the time). "Scheduled for …"
    /// with Undo, which takes it off the schedule and brings it back into the composer.
    private func schedule(_ at: Date) async {
        guard canSend else { return sendError = "Add a recipient" }
        if mail.lookOnly { return sendError = "Look-only mode: nothing is scheduled." }
        if let bad = files.failed {
            Haptics.warn()
            return sendError = "\(bad.file.filename) didn't upload. Remove it or attach it again."
        }
        Haptics.tap()
        sending = true
        saveTask?.cancel()
        await saveTask?.value
        let p = payload()
        finished = true
        dismiss()
        scheduleInBackground(p, at)
    }

    private func scheduleInBackground(_ sent: OutgoingMail, _ at: Date) {
        let files = files, inbox = from, original = draft, mail = mail, router = router, app = app
        let savedDraft = draftId
        let back = { (draftId: String?, attachments: [OutgoingFile], error: String?) -> ComposeDraft in
            var b = original
            b.to = sent.to
            b.cc = sent.cc
            b.bcc = sent.bcc
            b.subject = sent.subject
            b.html = sent.html
            b.draftId = draftId
            b.attachments = attachments
            b.scheduledAt = nil
            b.sendError = error
            return b
        }
        let reopen = { (b: ComposeDraft, note: String) async in
            if router.compose == nil {
                try? await Task.sleep(for: .milliseconds(700))
                router.compose = b
                if b.sendError == nil { mail.show(note) }
            } else {
                // Another email is open: this one waits in Drafts instead of replacing it.
                if b.sendError != nil {
                    var saved = sent
                    saved.attachments = b.attachments
                    saved.draftId = b.draftId
                    let _: OK? = try? await APIClient.shared.post("/api/drafts", saved, account: inbox, busy: false)
                }
                mail.show("\(note). It's in Drafts.")
            }
        }
        Task { @MainActor in
            let background = UIApplication.shared.beginBackgroundTask(withName: "schedule")
            defer { UIApplication.shared.endBackgroundTask(background) }
            mail.show("Scheduling…")
            do {
                await files.waitForUploads()
                if let bad = files.failed { throw APIError(status: 0, message: "\(bad.file.filename) didn't upload. Remove it or attach it again.") }
                var p = sent
                p.attachments = files.ready
                p.draftId = savedDraft ?? p.draftId
                let r: ScheduledReply = try await APIClient.shared.post("/api/scheduled", ScheduleBody(mail: p, at: (at.timeIntervalSince1970 * 1000).rounded(), review: original.review?.id), account: inbox)
                Haptics.success()
                mail.scheduledCount += 1
                if original.review != nil { await app.refreshPending() }
                mail.show("Scheduled for \(SendLater.text(Date(timeIntervalSince1970: r.scheduled.at / 1000)))") {
                    do {
                        let _: OK = try await APIClient.shared.delete("/api/scheduled/\(r.scheduled.id)", account: inbox)
                    } catch {
                        return mail.show(error.localizedDescription)
                    }
                    mail.scheduledCount = max(0, mail.scheduledCount - 1)
                    if original.review != nil { await app.refreshPending() }
                    await reopen(back(r.draftId, r.attachments ?? files.ready, nil), "Not scheduled · back in the composer")
                    if mail.folder == .scheduled || mail.folder == .drafts { await mail.load() }
                }
                if mail.folder == .scheduled || mail.folder == .drafts { await mail.load() }
            } catch {
                Haptics.warn()
                await reopen(back(savedDraft, files.ready, "Not scheduled: \(error.localizedDescription)"), "Not scheduled")
            }
        }
    }

    private func discard() async {
        saveTask?.cancel()
        finished = true
        files.dropAll()
        if let review = draft.review {
            // Discarded through its queue item, which deletes the Gmail draft.
            let _: Decided? = try? await APIClient.shared.post("/api/pending/\(review.id)", Decide(decision: "discard"), account: from)
            Haptics.tap()
            dismiss()
            mail.show("Discarded \(review.agent)'s draft")
            return await app.refreshPending()
        }
        if let id = draftId { let _: OK? = try? await APIClient.shared.delete("/api/drafts/\(id)", account: from) }
        Haptics.tap()
        dismiss()
        mail.show("Draft discarded")
    }

    /// Send back: the draft keeps the owner's edits so far, and the agent gets their note.
    private func sendBack() async {
        guard let review = draft.review else { return }
        if mail.lookOnly { return mail.show("Look-only mode: nothing changed") }
        saveTask?.cancel()
        await saveTask?.value
        await files.waitForUploads()
        dirty = true
        await saveDraft()
        do {
            let _: Decided = try await APIClient.shared.post("/api/pending/\(review.id)", Decide(decision: "return", note: sendBackNote), account: from)
            finished = true
            Haptics.tap()
            dismiss()
            mail.show("Sent back to \(review.agent)")
            await app.refreshPending()
        } catch {
            sendError = error.localizedDescription
        }
    }

    private func reviewBanner(_ review: ComposeDraft.Review) -> some View {
        HStack(spacing: 8) {
            AgentChip(name: review.agent)
            Text(review.status == "returned" ? "You sent this back" : review.version > 1 ? "v\(review.version) · revised\((review.revisedAfter ?? "").isEmpty ? "" : " after your note: “\(review.revisedAfter!)”")" : review.kind == "send_request" ? "Wants to send" : "Drafted for you")
                .font(.footnote)
                .lineLimit(2)
            Spacer(minLength: 4)
            Button("Send back") { sendBackAsk = true }
                .font(.footnote.weight(.semibold))
                .buttonStyle(.bordered)
                .controlSize(.small)
        }
        .padding(.vertical, 8)
        .padding(.horizontal, 10)
        .background(Brand.green.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
        .padding(.top, 8)
        .padding(.bottom, 4)
    }

    /// Closes at once, waits out the undo-send time (Settings → Inbox → Sending, lib/undosend.ts) under
    /// "Sending…" with Undo, then sends in the background (files still uploading go too, once they're
    /// up). Undo brings the email back into the composer to edit; so does a failure, with the reason.
    /// When another email is open by then, it is kept in Drafts instead, so nothing is replaced.
    private func send(forcePlaceholders: Bool = false) async {
        guard canSend else { return }
        if mail.lookOnly { return sendError = "Look-only mode: nothing is sent." }
        if let bad = files.failed {
            Haptics.warn()
            return sendError = "\(bad.file.filename) didn't upload. Remove it or attach it again."
        }
        if drafted != nil && !forcePlaceholders {
            let left = unfilledPlaceholders(in: body_.plainText)
            if !left.isEmpty {
                Haptics.warn()
                placeholderAlert = left
                return
            }
        }
        Haptics.tap()
        sending = true
        // A save in flight moves the files into Gmail; Send starts from where it left them.
        saveTask?.cancel()
        await saveTask?.value
        var p = payload()
        let files = files, inbox = from, track = track, review = draft.review, original = draft
        let mail = mail, app = app, router = router
        finished = true
        dismiss()
        // The email as it was at Send, for Undo and for a send that failed.
        let sent = p
        let back = { (error: String?) -> ComposeDraft in
            var b = original
            b.to = sent.to
            b.cc = sent.cc
            b.bcc = sent.bcc
            b.subject = sent.subject
            b.html = sent.html
            b.draftId = sent.draftId
            b.attachments = files.ready
            b.sendError = error
            return b
        }
        // Comes back in the composer; if another email is open by then, it goes to Drafts instead.
        let reopen = { (error: String?) async in
            if router.compose == nil {
                // Let the sheet finish closing before it comes back.
                try? await Task.sleep(for: .milliseconds(700))
                router.compose = back(error)
            } else {
                var saved = sent
                saved.attachments = files.ready
                let _: OK? = try? await APIClient.shared.post("/api/drafts", saved, account: inbox, busy: false)
                mail.show(error.map { "Not sent: \($0). It's in Drafts." } ?? "Not sent. It's in Drafts.")
            }
        }
        let wait = Double(app.undoSendSeconds)
        let held = HeldSend.start()
        if wait > 0 {
            mail.show("Sending…", undo: {
                guard held.cancel() else { return mail.show("Already sent") }
                mail.show("Not sent · back in the composer")
                await reopen(nil)
            }, hold: wait)
        } else {
            mail.show("Sending…")
        }
        Task { @MainActor in
            // Leaving the app during the wait sends at once; this keeps it running until the send is done.
            let background = UIApplication.shared.beginBackgroundTask(withName: "send")
            defer { UIApplication.shared.endBackgroundTask(background) }
            guard await held.wait(wait) else { return } // Undo took it back
            if wait > 0 { mail.show("Sending…") }
            struct R: Codable {
                struct Failed: Codable { var rcpt: String }
                var threadId: String?
                var failed: [Failed]?
                var reminder: ReminderInfo?
                var markedDone: Bool?
            }
            do {
                await files.waitForUploads()
                if let bad = files.failed { throw APIError(status: 0, message: "\(bad.file.filename) didn't upload. Remove it or attach it again.") }
                p.attachments = files.ready
                let r: R
                if let review {
                    // An agent's draft is sent through its queue item: decided once, with the owner's edits.
                    let d: Decided = try await APIClient.shared.post("/api/pending/\(review.id)", Decide(decision: "send", mail: p), account: inbox)
                    if d.item.status == "failed" { throw APIError(status: 409, message: d.item.result?.error ?? "Not sent") }
                    if d.item.status != "sent" { throw APIError(status: 409, message: "This draft was already \(d.item.status); nothing sent.") }
                    r = R(threadId: d.item.result?.threadId, failed: d.item.result?.failed?.map { .init(rcpt: $0.rcpt) }, reminder: nil, markedDone: d.item.result?.markedDone)
                    Task { await app.refreshPending() }
                } else {
                    r = try await APIClient.shared.post("/api/send", p, account: inbox)
                }
                Haptics.success()
                var note = track ? "Sent · tracking read status" : "Sent"
                if let rem = r.reminder, rem.pending {
                    note = "Sent · \(rem.auto ? "auto reminder" : "remind me") \(Remind.when(rem.at?.asDate))\(rem.condition == "no_reply" ? " if no reply" : "")"
                }
                if let failed = r.failed, !failed.isEmpty { note = "Sent, but not delivered to \(failed.map(\.rcpt).joined(separator: ", "))" }
                if r.markedDone == true, let id = r.threadId {
                    // Send and mark done (Settings → Inbox on the web): the server took the conversation
                    // out of the Inbox; Undo puts it back, as Done's Undo does.
                    mail.show("\(note) · marked done") { [mail] in
                        let _: OK? = try? await APIClient.shared.post("/api/actions", ActionBody(ids: [id], action: ThreadAction.undone.rawValue), account: inbox)
                        await mail.load()
                        mail.show("Undone")
                    }
                } else {
                    mail.show(note)
                }
                if let id = r.threadId, original.threadId == id { _ = try? await mail.detail(id, fresh: true) }
                await mail.load()
            } catch {
                Haptics.warn()
                await reopen(error.localizedDescription)
            }
        }
    }
}

/// Undo send: one email waits at a time. It goes when the wait is over, at once when another email is
/// sent or the app leaves the screen (iOS would pause the wait and hold the email until the app came
/// back), or never, if Undo took it back first. Everything runs on the main actor, so Undo and the
/// send can't both win.
@MainActor
final class HeldSend {
    private static var current: HeldSend?
    private static var watching = false
    private var state = State.waiting
    private var wake: CheckedContinuation<Void, Never>?
    private enum State { case waiting, going, cancelled }

    static func start() -> HeldSend {
        current?.goNow()
        let h = HeldSend()
        current = h
        if !watching {
            watching = true
            NotificationCenter.default.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { HeldSend.current?.goNow() }
            }
        }
        return h
    }

    /// Waits up to `seconds`; true when the email should go now, false when Undo took it back.
    func wait(_ seconds: Double) async -> Bool {
        if state == .waiting, seconds > 0 {
            let timer = Task { [weak self] in
                try? await Task.sleep(for: .seconds(seconds))
                self?.goNow()
            }
            await withCheckedContinuation { c in
                if state == .waiting { wake = c } else { c.resume() }
            }
            timer.cancel()
        }
        if state == .waiting { state = .going }
        if HeldSend.current === self { HeldSend.current = nil }
        return state == .going
    }

    /// Takes it back; false when it has already gone.
    func cancel() -> Bool {
        guard state == .waiting else { return false }
        state = .cancelled
        resume()
        return true
    }

    func goNow() {
        guard state == .waiting else { return }
        state = .going
        resume()
    }

    private func resume() {
        wake?.resume()
        wake = nil
    }
}

/// The owner's decision on an agent's draft (POST /api/pending/<id>).
private struct Decide: Encodable {
    var decision: String
    var mail: OutgoingMail? = nil
    var note: String? = nil
}

private struct Decided: Decodable { var item: QueueItem }

/// Draft for me (app/api/voice/draft, lib/voicedraft.ts DraftRequest).
private struct VoiceAsk: Encodable {
    var mode: String
    var threadId: String?
    var to: [Person]
    var subject: String
    var notes: String
    /// A worker's draft comes back as a job to wait on, so the composer can say who is writing.
    var queue = true
}

/// The draft (lib/voicedraft.ts DraftResult), or the job a worker is writing it in (QueuedDraft).
struct VoiceDraft: Decodable {
    var text: String?
    var unsure: [String]?
    var model: String?
    var usedVoice: Bool?
    var aiDraftRunId: String?
    var runId: String?
    var job: String?
    var worker: String?
}

/// A worker's job as the waiting client sees it (lib/jobs.ts JobView).
private struct WorkerJob: Decodable {
    var status: String
    var result: VoiceDraft?
    var error: String?
}
