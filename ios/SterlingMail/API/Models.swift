// The JSON the web app's API returns (lib/types.ts), as Swift values. Times are milliseconds.
import Foundation

struct Person: Codable, Hashable, Identifiable {
    var name: String
    var email: String
    var id: String { email.lowercased() }

    /// "Priya Shah", or the part before the @ when there is no name. Some senders put HTML entities
    /// in their From name ("Salt &amp; Pepper"); those are shown as the characters they stand for.
    var display: String { name.isEmpty ? String(email.split(separator: "@").first ?? Substring(email)) : name.htmlDecoded }
    var first: String { display.split(separator: " ").first.map(String.init) ?? display }
    var initial: String { String(display.first ?? "?").uppercased() }
    /// `Name <email>`, the form the API and the web composer use for guests.
    var full: String { name.isEmpty ? email : "\(name) <\(email)>" }
}

enum Folder: String, CaseIterable, Identifiable, Codable {
    case inbox, followup, important, starred, drafts, sent, done, reminders, scheduled, unsubscribed, spam, trash, all
    var id: String { rawValue }
    var label: String {
        switch self {
        case .inbox: "Inbox"
        case .followup: "Follow up"
        case .important: "Important"
        case .starred: "Starred"
        case .drafts: "Drafts"
        case .sent: "Sent"
        case .done: "Done"
        case .reminders: "Reminders"
        case .scheduled: "Scheduled"
        case .unsubscribed: "Unsubscribed"
        case .spam: "Spam"
        case .trash: "Trash"
        case .all: "All Mail"
        }
    }
    var symbol: String {
        switch self {
        case .inbox: "tray"
        case .followup: "arrowshape.turn.up.left.circle"
        case .important: "exclamationmark.circle"
        case .starred: "star"
        case .drafts: "doc"
        case .sent: "paperplane"
        case .done: "checkmark.circle"
        case .reminders: "clock"
        case .scheduled: "calendar.badge.clock"
        case .unsubscribed: "bell.slash"
        case .spam: "xmark.octagon"
        case .trash: "trash"
        case .all: "archivebox"
        }
    }
}

/// Where a search looks (UI.18). The same rules as lib/searchscope.ts (test/searchscope.test.ts
/// checks `choices`): a search starts in the open folder and can widen to another or to Everywhere
/// (All Mail plus Spam and Trash).
enum SearchScope: Hashable {
    case folder(Folder)
    case everywhere

    static let choices: [SearchScope] = [.folder(.inbox), .folder(.done), .folder(.sent), .folder(.spam), .folder(.trash), .everywhere]

    /// Reminders aren't a mailbox folder, so a search from there looks through All Mail; Scheduled emails are drafts.
    static func of(_ f: Folder) -> SearchScope {
        switch f {
        case .reminders: .folder(.all)
        case .scheduled: .folder(.drafts)
        default: .folder(f)
        }
    }

    /// The chips, with the open folder first when it isn't one of the standard ones.
    static func choices(start: SearchScope) -> [SearchScope] {
        choices.contains(start) ? choices : [start] + choices
    }

    var label: String {
        switch self {
        case .folder(let f): f.label
        case .everywhere: "Everywhere"
        }
    }

    /// The list's subtitle while a search is shown: "“invoice” in Spam", "“invoice” everywhere".
    func title(_ q: String) -> String {
        switch self {
        case .folder(let f): "“\(q)” in \(f.label)"
        case .everywhere: "“\(q)” everywhere"
        }
    }

    /// What /api/threads is asked for.
    var apiFolder: String {
        switch self {
        case .folder(let f): f.rawValue
        case .everywhere: Folder.all.rawValue
        }
    }
}

struct ReminderInfo: Codable, Hashable {
    var id: String
    var status: String // pending, returned, replied, cancelled
    var at: Double?
    var condition: String // no_reply, always
    var auto: Bool
    var since: Double
    var returnedAt: Double?
    var returnedTo: String? // inbox, followup (lib/remind.ts returnsTo)
    var waitingOn: [Person]? // Follow up rows: who it went to
    var sentAt: Double? // Follow up rows: when the email went out (the row's date is when it came back)

    var pending: Bool { status == "pending" }
}

struct ThreadSummary: Codable, Hashable, Identifiable {
    var id: String
    var subject: String
    var snippet: String
    var participants: [Person]
    var date: Double
    var unread: Bool
    var starred: Bool
    var inInbox: Bool
    var spam: Bool? // in Spam (lib/types.ts)
    var messageCount: Int
    var hasAttachment: Bool
    var draftId: String?
    var lastFromMe: Bool
    var label: String?
    var unsubscribable: Bool?
    var reminder: ReminderInfo?
    var agent: AgentTag? // Drafts: an item in the agent review queue (lib/types.ts AgentTag)
    var scheduled: ScheduledTag? // Scheduled and Drafts: set to send later (lib/types.ts ScheduledTag)

    /// Drafts can share a thread id with the conversation they answer; keep rows apart.
    var rowID: String { id + (draftId ?? "") }

    /// Swipe right (and Unsubscribe in the menus) works on any conversation with mail from someone
    /// else, as ⌘D does on the Mac (locked in on 2026-10-27). The server
    /// tries the List-Unsubscribe header, then the unsubscribe link in the email itself, and says
    /// so when there is none. `unsubscribable` (the header alone) left most marketing mail without
    /// a swipe: Unity's, for one, has no header but an unsubscribe link in the body.
    var canUnsubscribe: Bool { draftId == nil && participants.contains { $0.name != "me" } }
}

/// Send later (UI.14): when a scheduled email goes, or that it didn't (lib/sendlater.ts).
struct ScheduledTag: Codable, Hashable {
    var id: String
    var at: Double
    var status: String // waiting, sending, sent, failed, cancelled
    var error: String?
}

struct ListStatus: Codable, Hashable {
    var opens: Int
    var lastOpenAt: Double?
    var clicks: Int?
    var seen: Bool { opens > 0 || (clicks ?? 0) > 0 }
}

struct ThreadList: Codable {
    var threads: [ThreadSummary]
    var status: [String: ListStatus]?
    var next: String?
    var followUps: Int? // the Inbox and Follow up say how many follow-ups are waiting
    var scheduled: Int? // the Inbox and Scheduled say how many emails wait to send later
}

struct Attachment: Codable, Hashable, Identifiable {
    var messageId: String
    var partId: String
    var filename: String
    var mimeType: String
    var size: Int
    var url: String
    var id: String { messageId + "/" + partId }
}

struct Attendee: Codable, Hashable {
    var name: String
    var email: String
    var status: String
    var `self`: Bool
}

struct Invite: Codable, Hashable {
    var uid: String
    var method: String
    var status: String
    var summary: String
    var start: Double
    var end: Double
    var allDay: Bool
    var timezone: String
    var location: String
    var description: String
    var conferenceUrl: String
    var organizer: Person?
    var attendees: [Attendee]
    var myStatus: String?
}

struct Message: Codable, Hashable, Identifiable {
    var id: String
    var threadId: String
    var from: Person
    var to: [Person]
    var cc: [Person]
    var bcc: [Person]?
    var replyTo: [Person]?
    var subject: String
    var date: Double
    var html: String
    var text: String
    var snippet: String
    var fromMe: Bool
    var messageIdHeader: String
    var references: String
    var attachments: [Attachment]
    var invite: Invite?
    var reminderNote: Bool?

    var isReminderNote: Bool { reminderNote == true }
}

struct MailThread: Codable, Hashable, Identifiable {
    var id: String
    var subject: String
    var messages: [Message]
    var starred: Bool
    var inInbox: Bool
    var unread: Bool
    var label: String?
    var unsubscribable: Bool?
}

struct OpenEvent: Codable, Hashable {
    var openedAt: Double
    var device: String
    var client: String
    var who: String
}

struct ClickEvent: Codable, Hashable {
    var clickedAt: Double
    var url: String
    var device: String
    var client: String
    var who: String
}

struct ReadCopy: Codable, Hashable {
    var trackedId: String
    var recipient: Person
    var opens: Int
    var clicks: Int
}

struct ReadStatus: Codable, Hashable {
    var trackedId: String
    var sentAt: Double
    var recipients: [Person]
    var opens: [OpenEvent]
    var clicks: [ClickEvent]?
    var copies: [ReadCopy]?

    var seen: Bool { !opens.isEmpty || !(clicks ?? []).isEmpty }
    /// "Opened by Priya, Marcus": everyone whose copy was opened or clicked, first names.
    var openedBy: [String] {
        let people = (copies ?? []).filter { $0.opens > 0 || $0.clicks > 0 }.map { $0.recipient.first }
        if !people.isEmpty { return people }
        var seenWho: [String] = []
        for w in opens.map(\.who) + (clicks ?? []).map(\.who) where !seenWho.contains(w) { seenWho.append(w) }
        return seenWho
    }
}

struct ThreadDetail: Codable {
    var thread: MailThread
    var status: [String: ReadStatus]?
    var reminder: ReminderInfo?
}

struct Account: Codable, Hashable, Identifiable {
    var email: String
    var name: String
    var primary: Bool
    var id: String { email }
}

struct AccessStatus: Codable, Hashable {
    var ok: Bool
    var message: String?
    var next: String?
}

struct SignUpInfo: Codable, Hashable {
    var inviteOnly: Bool
}

struct Me: Codable {
    var signedIn: Bool
    var demo: Bool?
    var me: Person?
    var accounts: [Account]?
    var notice: Notice?
    var access: AccessStatus?
    var signUp: SignUpInfo?
}

/// The one notice over the app (lib/edition.ts): a key of the owner's that stopped working. Buttons that
/// sell something (`buy`) are the web's only.
struct Notice: Codable, Hashable {
    struct Action: Codable, Hashable {
        var label: String
        var href: String?
        var buy: Bool?
        var post: String?
        var body: [String: Bool]?
    }
    var id: String
    var text: String
    var actions: [Action]
    var shown: [Action] { actions.filter { $0.buy != true } }
}

struct Snippet: Codable, Hashable, Identifiable {
    var id: String
    var name: String
    var subject: String
    var bodyHtml: String
    var sends: Int
    var opened: Int
}

struct ReminderSettings: Codable, Hashable {
    var days: Int = 2
    var hour: Int = 8
    var minute: Int = 0
    var condition: String = "no_reply"
    var auto: String = "follow_up"
    var weekdaysOnly: Bool = true
    var tz: String = "America/New_York"
}

struct DraftData: Codable {
    var to: [Person]
    var cc: [Person]
    var bcc: [Person]?
    var subject: String
    var html: String
    var threadId: String
    var inReplyTo: String
    var references: String
    var attachments: [OutgoingFile]? // servers before attachments leave it out
}

/// Where a file on an email being written waits until it is sent (lib/attachments.ts FileSource):
/// an upload (`key`), or a file already in the mailbox (`messageId` + `partId`: a forwarded email's,
/// or the saved draft's).
struct FileSource: Codable, Hashable {
    var kind: String // "upload" | "gmail"
    var key: String?
    var messageId: String?
    var partId: String?

    static func upload(_ key: String) -> FileSource { FileSource(kind: "upload", key: key) }
    static func gmail(_ messageId: String, _ partId: String) -> FileSource { FileSource(kind: "gmail", messageId: messageId, partId: partId) }
}

/// A file on an outgoing email (lib/attachments.ts OutgoingFile). `inline` marks a picture shown in
/// the text by the web composer; the native composer sends every file as an attachment.
struct OutgoingFile: Codable, Hashable, Identifiable {
    var id: String
    var filename: String
    var mimeType: String
    var size: Int
    var inline: Bool?
    var source: FileSource
}

struct Signature: Codable {
    var html: String
}

struct Pending: Codable, Identifiable, Hashable {
    struct Mail: Codable, Hashable {
        var to: [Person]
        var cc: [Person]
        var bcc: [Person]
        var subject: String
        var html: String
    }
    var id: String
    var account: String
    var mail: Mail
    var requestedBy: String
    var status: String
    var createdAt: Double
}

/// The agent behind a draft in the review queue, for the chip on its row.
struct AgentTag: Codable, Hashable {
    var reviewId: String
    var name: String
    var kind: String // draft, send_request
}

/// One item in the agent review queue (lib/queue.ts QueueItem): an email an agent wrote for the owner.
struct QueueItem: Codable, Identifiable, Hashable {
    struct Mail: Codable, Hashable {
        var to: [Person]
        var cc: [Person]
        var bcc: [Person]
        var subject: String
        var html: String
        var attachments: [OutgoingFile]?
    }
    struct Result: Codable, Hashable {
        struct Failed: Codable, Hashable { var rcpt: String; var error: String }
        var delivered: [String]?
        var failed: [Failed]?
        var error: String?
        var elsewhere: Bool?
        var threadId: String?
        var markedDone: Bool? // send and mark done took the conversation out of the Inbox
        struct Scheduled: Codable, Hashable { var id: String; var at: Double }
        var scheduled: Scheduled? // the owner set it to send later: the scheduled email and when (ms)
    }
    var id: String
    var kind: String // draft, send_request
    var status: String // waiting, scheduled, sending, sent, failed, returned, discarded, superseded
    var account: String
    var agent: String
    var requestedBy: String
    var draftId: String?
    var threadId: String?
    var mail: Mail
    var note: String
    var version: Int?
    var revisedAfter: String? // the owner's note the latest revision answers
    var diff: Diff? // sent: what the owner changed (lib/diff.ts ReviewDiff, the parts shown here)
    var result: Result?
    var createdAt: Double
    var decidedAt: Double?

    struct Diff: Codable, Hashable {
        var edited: Bool
        var summary: String
    }

    var open: Bool { status == "waiting" || status == "returned" }
    /// "v2 · Codex revised after your note: “shorter”"
    var revisedLine: String? {
        guard let v = version, v > 1 else { return nil }
        return "v\(v) · \(agent) revised" + ((revisedAfter ?? "").isEmpty ? "" : " after your note: “\(revisedAfter!)”")
    }
    var statusLine: String {
        switch status {
        case "waiting": kind == "send_request" ? "Wants to send" : "Draft"
        case "sent": result?.elsewhere == true ? "Sent outside \(Brand.name)" : diff?.edited == true ? "Sent · \(diff!.summary)" : "Sent"
        case "returned": "Sent back"
        case "discarded": result?.elsewhere == true ? "Deleted outside \(Brand.name)" : "Discarded"
        case "superseded": "Replaced"
        case "scheduled": result?.scheduled.map { "Sends \(SendLater.text(Date(timeIntervalSince1970: $0.at / 1000)))" } ?? "Scheduled"
        case "failed": "Failed"
        default: "Sending…"
        }
    }
    /// The first words of the email, for the row.
    var firstLine: String {
        mail.html.replacingOccurrences(of: #"<(style|script)[^>]*>[\s\S]*?</\1>"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"<br\s*/?>|</(p|div|li)>"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"<[^>]+>"#, with: "", options: .regularExpression)
            .htmlDecoded
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }
}

struct QueueList: Codable { var items: [QueueItem]; var waiting: Int }

/// A batch of inbox work an agent proposed (lib/propose.ts Proposal). Nothing happens until the owner
/// approves an item.
struct Proposal: Codable, Identifiable, Hashable {
    struct Item: Codable, Identifiable, Hashable {
        struct Params: Codable, Hashable { var at: Double?; var condition: String?; var label: String?; var reviewId: String?; var body: String? }
        struct Proposed: Codable, Hashable { var action: String }
        struct Snap: Codable, Hashable { var from: String; var subject: String; var snippet: String }
        struct Result: Codable, Hashable { var note: String? }
        var id: String
        var threadId: String
        var action: String
        var params: Params
        var reason: String
        var thread: Snap
        var status: String // pending, approved, applied, failed, dismissed, undone
        var result: Result?
        var decidedBy: String?
        var included: Bool? // the item's switch (missing from older servers: on)
        var proposed: Proposed? // what the agent first proposed, once the owner changed it

        var isOn: Bool { included ?? true }
        /// Approve skips a reply with no text.
        var approvable: Bool { isOn && !(action == "reply" && (params.body ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) }

        /// What it would do, for the row.
        var actionLabel: String {
            switch action {
            case "done": "Archive"
            case "undone": "Back to Inbox"
            case "trash": "Trash"
            case "untrash": "Restore"
            case "star": "Star"
            case "unstar": "Unstar"
            case "read": "Mark read"
            case "unread": "Mark unread"
            case "unsubscribe": "Unsubscribe"
            case "remind": "Remind me " + (params.at.map { Remind.when($0.asDate) } ?? "someday")
            case "label": "Label “\(params.label ?? "")”"
            case "draft_reply": "Reply drafted (Agent drafts)"
            case "reply": "Reply"
            default: action
            }
        }
    }
    var id: String
    var account: String
    var agent: String
    var title: String
    var rationale: String
    var status: String // open, done, dismissed, expired
    var createdAt: Double
    var decidedAt: Double?
    var source: String? // "auto": a scheduled Auto triage pass
    var model: String? // the model that made it
    var items: [Item]

    var waiting: [Item] { items.filter { $0.status == "pending" } }
    /// The batch's button, as on the web (lib/propose.ts approveLabel): "Approve 7 of 12".
    var approveLabel: String {
        let n = waiting.count, on = waiting.filter(\.approvable).count
        if on == 0 { return "Nothing to approve" }
        return on < n ? "Approve \(on) of \(n)" : n == 1 ? "Approve" : "Approve all \(n)"
    }
}

struct ProposalList: Codable {
    struct History: Codable { var batches: Int; var byAccount: [String: Int]? }
    var proposals: [Proposal]
    var open: Int
    var history: History?
}

/// What one auto-triage pass did (lib/autotriage.ts RunResult): Run now and Sweep now answer it.
/// `jobId` without `proposalId`: a worker or the agent on the API is still writing the batch.
struct TriageRun: Codable, Hashable { var candidates: Int; var items: Int; var error: String?; var model: String; var jobId: String?; var proposalId: String?; var working: Bool? }

/// Auto triage settings for one inbox (lib/autotriage.ts TriageSettings).
struct TriageInbox: Codable, Identifiable, Hashable {
    struct Run: Codable, Hashable { var at: Double; var candidates: Int; var items: Int; var costUsd: Double; var error: String?; var model: String }
    var account: String
    var enabled: Bool
    var everyHours: Int
    var model: String
    var lastRunAt: Double?
    var lastResult: Run?
    var id: String { account }
}
struct TriageModel: Codable, Hashable { var id: String; var label: String; var note: String; var inPerM: Double; var outPerM: Double; var ai: Bool }
struct TriageFrequency: Codable, Hashable { var hours: Int; var label: String; var perDay: Int }
struct TriageData: Codable {
    var inboxes: [TriageInbox]
    var models: [TriageModel]
    var frequencies: [TriageFrequency]
    /// Why an inbox that is on isn't really being sorted (lib/autotriage.ts notRunning), by inbox.
    var waiting: [String: String]?
}

/// The body /api/send and /api/drafts take (OutgoingMail in lib/types.ts).
struct OutgoingMail: Encodable {
    struct Remind: Encodable {
        var at: Double?
        var condition: String?
        var off: Bool?
        func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            if off == true {
                try c.encode(true, forKey: .off)
            } else {
                // `at: null` means someday, so it has to be written out.
                try c.encode(at, forKey: .at)
                try c.encode(condition ?? "no_reply", forKey: .condition)
            }
        }
        enum CodingKeys: String, CodingKey { case at, condition, off }
    }
    var to: [Person]
    var cc: [Person]
    var bcc: [Person]
    var subject: String
    var html: String
    var quoteHtml: String?
    var threadId: String?
    var inReplyTo: String?
    var references: String?
    var snippetIds: [String]
    var draftId: String?
    var aiDraftRunId: String?
    var track: Bool
    var withSignature: Bool
    var remind: Remind?
    var tz: String
    var attachments: [OutgoingFile] = []
}

extension String {
    /// &amp; &lt; &gt; &quot; &#39; and numeric entities as plain characters.
    var htmlDecoded: String {
        guard contains("&") else { return self }
        var out = self
        for (k, v) in [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&apos;", "'"), ("&nbsp;", " ")] {
            out = out.replacingOccurrences(of: k, with: v)
        }
        while let r = out.range(of: #"&#(x[0-9a-fA-F]+|[0-9]+);"#, options: .regularExpression) {
            let body = out[r].dropFirst(2).dropLast()
            let code = body.hasPrefix("x") ? UInt32(body.dropFirst(), radix: 16) : UInt32(body)
            out.replaceSubrange(r, with: code.flatMap(Unicode.Scalar.init).map { String(Character($0)) } ?? "")
        }
        return out.replacingOccurrences(of: "&amp;", with: "&")
    }
}

extension Double {
    var asDate: Date { Date(timeIntervalSince1970: self / 1000) }
}

extension Date {
    var ms: Double { (timeIntervalSince1970 * 1000).rounded() }
}
