// One conversation: pushed onto the inbox (swipe from the left edge to go back), message cards with
// earlier ones folded, read status, invitations, attachments, the reminder row, and the actions in
// the glass bottom bar.
import SwiftUI

struct ThreadScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(MailStore.self) private var mail
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss
    let summary: ThreadSummary

    @State private var detail: ThreadDetail?
    @State private var error: String?
    @State private var expanded: Set<String> = []
    @State private var readSheet: ReadSheetItem?

    /// The row as the list has it now (star and unread change while the conversation is open).
    private var current: ThreadSummary { mail.threads.first { $0.rowID == summary.rowID } ?? summary }
    private var thread: MailThread? { detail?.thread }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                header
                if let thread {
                    ForEach(thread.messages) { m in
                        message(m)
                    }
                    ReminderRow(thread: thread, reminder: detail?.reminder) {
                        router.remind = RemindTarget(thread: current)
                    } onCancel: {
                        Task { await mail.cancelReminder(thread.id) }
                    }
                } else if let error {
                    ContentUnavailableView("Couldn't open this conversation", systemImage: "exclamationmark.bubble", description: Text(error))
                } else {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                }
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 24)
        }
        .background(Brand.cream)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                PersonCapsule(person: person)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    mail.toggleStar(current)
                } label: {
                    Image(systemName: current.starred ? "star.fill" : "star")
                        .foregroundStyle(current.starred ? .yellow : .primary)
                }
                .accessibilityLabel(current.starred ? "Unstar" : "Star")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if mail.isSpam(current) {
                        Button { act(.unspam) } label: { Label("Not Spam", systemImage: "checkmark.shield") }
                    }
                    Button { mail.toggleRead(current); dismiss() } label: { Label("Mark as Unread", systemImage: "envelope.badge") }
                    if summary.canUnsubscribe {
                        Button { act(.unsubscribe) } label: { Label("Unsubscribe", systemImage: "bell.slash") }
                    }
                    if let thread {
                        Button { router.schedule = thread } label: { Label("Create a Meeting", systemImage: "calendar.badge.plus") }
                    }
                    if !current.inInbox, !mail.isSpam(current) {
                        Button { act(.undone) } label: { Label("Move to Inbox", systemImage: "tray.and.arrow.down") }
                    }
                    if !mail.isSpam(current) {
                        Divider()
                        Button(role: .destructive) { act(.spam) } label: { Label("Report Spam", systemImage: "xmark.octagon") }
                    }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .accessibilityLabel("More")
            }
            ToolbarItemGroup(placement: .bottomBar) {
                if current.inInbox || mail.folder == .inbox {
                    Button { act(.done) } label: { Image(systemName: "checkmark") }
                        .accessibilityLabel("Mark Done")
                } else {
                    Button { act(.undone) } label: { Image(systemName: "tray.and.arrow.down") }
                        .accessibilityLabel("Move to Inbox")
                }
                Button { router.remind = RemindTarget(thread: current) } label: {
                    Image(systemName: detail?.reminder?.pending == true ? "clock.badge.checkmark" : "clock")
                }
                .accessibilityLabel("Remind Me")
                Button { act(.trash) } label: { Image(systemName: "trash") }
                    .accessibilityLabel("Trash")
            }
            ToolbarSpacer(.flexible, placement: .bottomBar)
            ToolbarItemGroup(placement: .bottomBar) {
                Button { reply(.forward) } label: { Image(systemName: "arrowshape.turn.up.right") }
                    .accessibilityLabel("Forward")
                Button { reply(.reply) } label: { Image(systemName: "arrowshape.turn.up.left") }
                    .accessibilityLabel("Reply")
            }
            ToolbarSpacer(.fixed, placement: .bottomBar)
            ToolbarItem(placement: .bottomBar) {
                Button { reply(.replyAll) } label: { Image(systemName: "arrowshape.turn.up.left.2.fill") }
                    .buttonStyle(.glassProminent)
                    .accessibilityLabel("Reply All")
            }
        }
        .sheet(item: $readSheet) { item in
            ReadStatusSheet(status: item.status)
        }
        .task(id: summary.id) {
            if let d = mail.cached(summary.id) { show(d) }
            // Gmail sometimes asks to slow down (429); wait and try again before giving up.
            for attempt in 0..<4 {
                do {
                    show(try await mail.detail(summary.id, fresh: true, busy: detail == nil))
                    mail.markRead(current)
                    break
                } catch let e as APIError where e.status == 429 && attempt < 3 {
                    try? await Task.sleep(for: .seconds(Double(3 << attempt)))
                    if Task.isCancelled { return }
                } catch {
                    if detail == nil { self.error = error.localizedDescription }
                    break
                }
            }
            // Read status updates while the conversation is open.
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(15))
                if Task.isCancelled { break }
                await mail.refreshStatus(summary.id)
                if let d = mail.cached(summary.id) { detail = d }
            }
        }
        .onChange(of: mail.cached(summary.id)?.reminder) { _, r in detail?.reminder = r }
        .onChange(of: mail.cached(summary.id)?.thread.messages.count) { _, _ in
            // A reply sent from here: show it, open.
            guard let d = mail.cached(summary.id) else { return }
            detail = d
            if let last = d.thread.messages.last(where: { !$0.isReminderNote }) { expanded.insert(last.id) }
        }
        .onChange(of: mail.cached(summary.id)?.thread.starred) { _, s in if let s { detail?.thread.starred = s } }
    }

    private func show(_ d: ThreadDetail) {
        let firstTime = detail == nil
        detail = d
        error = nil
        if firstTime {
            // Latest message open, earlier ones folded (another app's reminder note never opens).
            let all = UserDefaults.standard.bool(forKey: "SMExpandAll")
            expanded = Set(d.thread.messages.filter { !$0.isReminderNote }.suffix(all ? 100 : 1).map(\.id))
        }
    }

    private var person: Person {
        let msgs = thread?.messages.filter { !$0.isReminderNote } ?? []
        if let other = msgs.last(where: { !$0.fromMe })?.from { return other }
        if let m = msgs.last { return m.to.first ?? m.from }
        return summary.participants.first ?? Person(name: "", email: "")
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(thread?.subject ?? summary.subject)
                .font(.title2.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            HStack(spacing: 8) {
                if let label = thread?.label ?? summary.label { LabelChip(label: label) }
                if thread?.unsubscribable == true {
                    Button("Unsubscribe") { act(.unsubscribe) }
                        .font(.subheadline.weight(.medium))
                }
            }
        }
        .padding(.top, 8)
        .padding(.bottom, 4)
    }

    @ViewBuilder
    private func message(_ m: Message) -> some View {
        if m.isReminderNote {
            QuietRow(text: "Reminder returned (another app)", date: m.date)
        } else if expanded.contains(m.id) {
            MessageCard(m: m, status: detail?.status?[m.id], account: app.account) {
                withAnimation(.snappy) { _ = expanded.remove(m.id) }
            } onRead: { readSheet = ReadSheetItem(status: $0) }
        } else {
            Button {
                withAnimation(.snappy) { _ = expanded.insert(m.id) }
            } label: {
                HStack(spacing: 8) {
                    Text(m.fromMe ? "Me" : m.from.display).font(.subheadline.weight(.semibold)).lineLimit(1)
                    if m.fromMe, let s = detail?.status?[m.id] { Checks(opened: s.seen) }
                    Text(m.snippet).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                    Spacer(minLength: 4)
                    if !m.attachments.isEmpty { Image(systemName: "paperclip").font(.caption).foregroundStyle(.secondary) }
                    Text(Fmt.list(m.date)).font(.caption).foregroundStyle(.secondary)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .background(Brand.card, in: RoundedRectangle(cornerRadius: 14))
            }
            .buttonStyle(.plain)
        }
    }

    private func act(_ a: ThreadAction) {
        if mail.move(current, a) {
            // Leave for the list, which already shows the conversation gone.
            dismiss()
        }
    }

    private func reply(_ mode: ComposeDraft.Mode) {
        guard let thread else { return }
        router.compose = ComposeDraft.reply(mode, to: thread, mine: app.myAddresses)
    }
}

struct ReadSheetItem: Identifiable {
    let id = UUID()
    var status: ReadStatus
}

/// The person in a glass capsule at the top of the conversation.
struct PersonCapsule: View {
    var person: Person
    var body: some View {
        HStack(spacing: 8) {
            Avatar(person: person, size: 26)
            VStack(alignment: .leading, spacing: 0) {
                Text(person.display).font(.subheadline.weight(.semibold)).lineLimit(1)
                if !person.name.isEmpty {
                    Text(person.email).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
            }
        }
        .padding(.leading, 4)
        .padding(.trailing, 12)
        .padding(.vertical, 4)
        .glassEffect(.regular, in: Capsule())
        .accessibilityElement(children: .combine)
    }
}

struct QuietRow: View {
    var text: String
    var date: Double?
    var body: some View {
        HStack {
            Text(text)
            Spacer()
            if let date { Text(Fmt.list(date)) }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }
}

/// Under the messages: "Auto reminder returned · 8:00 AM", or the waiting reminder with Change / Cancel.
struct ReminderRow: View {
    var thread: MailThread
    var reminder: ReminderInfo?
    var onChange: () -> Void
    var onCancel: () -> Void

    var body: some View {
        if let r = reminder {
            let lastAt = thread.messages.filter { !$0.isReminderNote }.map(\.date).max() ?? 0
            if r.status == "returned", let back = r.returnedAt, back >= lastAt {
                QuietRow(text: r.auto ? "Auto reminder returned" : "Reminder returned", date: back)
            } else if r.pending {
                HStack(spacing: 10) {
                    Image(systemName: "clock").foregroundStyle(.orange)
                    Text(Remind.title(r)).font(.subheadline)
                    Spacer()
                    Button("Change", action: onChange).font(.subheadline.weight(.medium))
                    Button("Cancel", role: .destructive, action: onCancel).font(.subheadline)
                }
                .padding(14)
                .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 14))
            }
        }
    }
}

struct MessageCard: View {
    @Environment(Router.self) private var router
    var m: Message
    var status: ReadStatus?
    var account: String
    var onCollapse: () -> Void
    var onRead: (ReadStatus) -> Void
    @State private var original = false
    @State private var details = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 10) {
                Avatar(person: m.fromMe ? Person(name: "Me", email: m.from.email) : m.from, size: 36)
                Button {
                    details.toggle()
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(m.fromMe ? "Me" : m.from.display).font(.subheadline.weight(.semibold)).lineLimit(1)
                            Spacer(minLength: 4)
                            Text(Fmt.message(m.date)).font(.caption).foregroundStyle(.secondary)
                        }
                        HStack(spacing: 4) {
                            Text(recipients).lineLimit(1)
                            Image(systemName: details ? "chevron.up" : "chevron.down")
                        }
                        .font(.caption).foregroundStyle(.secondary)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint(details ? "Hide address details" : "Show address details")
                Button(action: onCollapse) {
                    Image(systemName: "minus")
                        .font(.subheadline.weight(.medium))
                        .frame(width: 40, height: 40)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Collapse message")
            }

            if details {
                MessageDetails(m: m)
            }

            if let invite = m.invite {
                InviteCard(invite: invite, account: account)
                Button(original ? "Hide original email" : "Show original email") { original.toggle() }
                    .font(.footnote)
                if original { EmailBody(html: m.html) }
            } else {
                EmailBody(html: m.html)
            }

            if !m.attachments.isEmpty {
                AttachmentStrip(items: m.attachments)
            }

            if m.fromMe, let status {
                Button {
                    onRead(status)
                } label: {
                    HStack(spacing: 6) {
                        Text(status.seen ? "Opened by \(status.openedBy.joined(separator: ", "))" : "Not opened yet")
                        Checks(opened: status.seen)
                    }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(14)
        .background(Brand.card, in: RoundedRectangle(cornerRadius: 18))
        .contextMenu {
            Button { UIPasteboard.general.string = m.from.email } label: { Label("Copy \(m.from.email)", systemImage: "doc.on.doc") }
            Button { UIPasteboard.general.string = m.text } label: { Label("Copy Text", systemImage: "text.quote") }
        }
    }

    private var recipients: String {
        let names = (m.to + m.cc).map { $0.email.lowercased() == account.lowercased() ? "me" : $0.first }
        return names.isEmpty ? "Details" : "to " + names.joined(separator: ", ")
    }
}

private struct MessageDetails: View {
    let m: Message
    @State private var copied: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            addressRow("From", m.from)
            addressRows("Reply-To", m.replyTo ?? [])
            addressRows("To", m.to)
            addressRows("Cc", m.cc)
            addressRows("Bcc", m.bcc ?? [])
        }
        .padding(10)
        .background(Brand.cream.opacity(0.72), in: RoundedRectangle(cornerRadius: 12))
        .task(id: copied) {
            guard copied != nil else { return }
            try? await Task.sleep(for: .seconds(2))
            if !Task.isCancelled { copied = nil }
        }
    }

    @ViewBuilder
    private func addressRows(_ label: String, _ people: [Person]) -> some View {
        ForEach(people.indices, id: \.self) { index in
            addressRow(label, people[index])
        }
    }

    private func addressRow(_ label: String, _ person: Person) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(label)
                .font(.caption.weight(.medium))
                .foregroundStyle(.secondary)
                .frame(width: 54, alignment: .leading)
            VStack(alignment: .leading, spacing: 1) {
                if !person.name.isEmpty { Text(person.display).font(.subheadline) }
                Text(person.email).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 4)
            Button {
                UIPasteboard.general.string = person.email
                copied = person.email
            } label: {
                Image(systemName: copied == person.email ? "checkmark" : "doc.on.doc")
                    .font(.caption.weight(.semibold))
                    .frame(width: 40, height: 40)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(copied == person.email ? "Copied \(person.email)" : "Copy \(person.email)")
        }
    }
}

struct ReadStatusSheet: View {
    var status: ReadStatus
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if !status.seen {
                    Section {
                        Text("Not opened yet")
                        Text("Sent \(Fmt.open(status.sentAt))").foregroundStyle(.secondary)
                    }
                }
                if !status.opens.isEmpty {
                    Section("Opened \(status.opens.count) \(status.opens.count == 1 ? "time" : "times")") {
                        ForEach(Array(status.opens.enumerated()), id: \.offset) { _, o in
                            row(device: o.device, who: o.who, detail: nil, at: o.openedAt)
                        }
                    }
                }
                if let clicks = status.clicks, !clicks.isEmpty {
                    Section("Clicked \(clicks.count) \(clicks.count == 1 ? "link" : "links")") {
                        ForEach(Array(clicks.enumerated()), id: \.offset) { _, c in
                            row(device: c.device, who: c.who, detail: URL(string: c.url)?.host(), at: c.clickedAt)
                        }
                    }
                }
                let unseen = (status.copies ?? []).filter { $0.opens == 0 && $0.clicks == 0 }
                if !unseen.isEmpty && (status.copies ?? []).count > 1 {
                    Section("Not opened yet") {
                        ForEach(unseen, id: \.trackedId) { Text($0.recipient.display) }
                    }
                }
            }
            .navigationTitle("Read Status")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func row(device: String, who: String, detail: String?, at: Double) -> some View {
        HStack(spacing: 12) {
            Image(systemName: device == "desktop" ? "desktopcomputer" : device == "mobile" ? "iphone" : device == "tablet" ? "ipad" : "eye.slash")
                .foregroundStyle(.secondary)
                .frame(width: 24)
            VStack(alignment: .leading, spacing: 2) {
                Text(who)
                if let detail { Text(detail).font(.caption).foregroundStyle(.secondary) }
            }
            Spacer()
            Text(Fmt.open(at)).font(.caption).foregroundStyle(.secondary)
        }
    }
}

/// Files as tiles; a tap opens Quick Look (its Share button saves to Files or sends elsewhere).
struct AttachmentStrip: View {
    @Environment(Router.self) private var router
    @Environment(MailStore.self) private var mail
    var items: [Attachment]
    @State private var loading: String?

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(items) { a in
                    Button {
                        open(a)
                    } label: {
                        HStack(spacing: 10) {
                            ZStack {
                                Image(systemName: icon(a))
                                    .font(.title3)
                                    .foregroundStyle(Brand.green)
                                    .opacity(loading == a.id ? 0 : 1)
                                if loading == a.id { ProgressView() }
                            }
                            .frame(width: 28)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(a.filename).font(.footnote.weight(.medium)).lineLimit(1)
                                Text(Fmt.size(a.size)).font(.caption2).foregroundStyle(.secondary)
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 10)
                        .frame(maxWidth: 220, alignment: .leading)
                        .background(.quaternary.opacity(0.6), in: RoundedRectangle(cornerRadius: 12))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(a.filename), \(Fmt.size(a.size))")
                }
            }
        }
    }

    private func open(_ a: Attachment) {
        guard loading == nil else { return }
        loading = a.id
        Haptics.tap()
        Task {
            defer { loading = nil }
            do {
                router.quickLook = try await APIClient.shared.download(a)
            } catch {
                mail.show(error.localizedDescription)
            }
        }
    }

    private func icon(_ a: Attachment) -> String {
        let t = a.mimeType.lowercased()
        if t.hasPrefix("image/") { return "photo" }
        if t == "application/pdf" { return "doc.richtext" }
        if t.contains("sheet") || t.contains("excel") || t.contains("csv") { return "tablecells" }
        if t.contains("presentation") || t.contains("powerpoint") { return "rectangle.on.rectangle" }
        if t.contains("word") || t.hasPrefix("text/") { return "doc.text" }
        if t.hasPrefix("video/") { return "film" }
        if t.hasPrefix("audio/") { return "waveform" }
        if t.contains("zip") { return "doc.zipper" }
        return "doc"
    }
}
