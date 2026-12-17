// Brand, haptics, dates and reminder times shared by the screens.
import SwiftUI
import UIKit

enum Brand {
    /// The product's name, as the Home Screen shows it: CFBundleDisplayName from project.yml (the
    /// web's lib/brand.ts DEFAULT_APP_NAME; test/brand.test.ts keeps them the same).
    static let name = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "Angel Mail"
    /// British Racing Green #004D2B (a lighter green in dark mode, from the asset catalog).
    static let green = Color("AccentColor")
    /// Cream #FDFBF7 in light mode.
    static let cream = Color("Cream")
    static let card = Color("Card")
    static let opened = Color(red: 0.13, green: 0.6, blue: 0.33)
}

@MainActor
enum Haptics {
    static func tap() { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    static func select() { UISelectionFeedbackGenerator().selectionChanged() }
    static func success() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    static func warn() { UINotificationFeedbackGenerator().notificationOccurred(.warning) }
}

enum Fmt {
    /// 9:41 AM today, OCT 8 this year, Oct 8, 25 before.
    static func list(_ ms: Double) -> String {
        let d = ms.asDate
        let cal = Calendar.current
        if cal.isDateInToday(d) { return d.formatted(date: .omitted, time: .shortened) }
        if cal.isDate(d, equalTo: .now, toGranularity: .year) { return d.formatted(.dateTime.month(.abbreviated).day()) }
        return d.formatted(.dateTime.month(.abbreviated).day().year(.twoDigits))
    }

    /// The heading a conversation sits under: none for today, "Yesterday", then "October 13th".
    static func dayHeading(_ ms: Double) -> String {
        let d = ms.asDate
        let cal = Calendar.current
        if cal.isDateInToday(d) || d > .now { return "" }
        if cal.isDateInYesterday(d) { return "Yesterday" }
        let f = NumberFormatter()
        f.numberStyle = .ordinal
        let day = f.string(from: NSNumber(value: cal.component(.day, from: d))) ?? ""
        let month = d.formatted(.dateTime.month(.wide))
        return cal.isDate(d, equalTo: .now, toGranularity: .year) ? "\(month) \(day)" : "\(month) \(day), \(cal.component(.year, from: d))"
    }

    /// "Tue Oct 06, 6:33 PM", as on the read-status card.
    static func open(_ ms: Double) -> String {
        ms.asDate.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day(.twoDigits).hour().minute())
    }

    static func message(_ ms: Double) -> String {
        let d = ms.asDate
        if Calendar.current.isDateInToday(d) { return d.formatted(date: .omitted, time: .shortened) }
        return d.formatted(.dateTime.month(.abbreviated).day().hour().minute())
    }

    static func size(_ bytes: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
    }

    /// "Priya, Marcus" for list rows; one person shows in full.
    static func participants(_ ps: [Person]) -> String {
        if ps.count == 1 { return ps[0].display }
        return ps.prefix(3).map { $0.name == "me" ? "me" : $0.first }.joined(separator: ", ")
    }
}

/// Reminder times the way lib/remind.ts makes them, in the phone's time zone.
enum Remind {
    struct Option: Identifiable {
        var id: String { label }
        var label: String
        var at: Date?
    }

    private static var cal: Calendar { Calendar.current }

    private static func at(_ day: Date, _ s: ReminderSettings) -> Date {
        cal.date(bySettingHour: s.hour, minute: s.minute, second: 0, of: day) ?? day
    }

    private static func addWeekdays(_ from: Date, _ n: Int) -> Date {
        var d = from
        var left = n
        while left > 0 {
            d = cal.date(byAdding: .day, value: 1, to: d)!
            if !cal.isDateInWeekend(d) { left -= 1 }
        }
        return d
    }

    /// The Remind me presets: tomorrow, later today, in 2 days, next week, this weekend, in 2 weeks, someday.
    static func presets(_ s: ReminderSettings, now: Date = .now) -> [Option] {
        var out: [Option] = []
        out.append(Option(label: "tomorrow", at: at(cal.date(byAdding: .day, value: 1, to: now)!, s)))
        let later = cal.date(byAdding: .hour, value: 3, to: now)!
        if cal.isDate(later, inSameDayAs: now) {
            out.append(Option(label: "later today", at: cal.date(bySetting: .minute, value: 0, of: later)))
        }
        out.append(Option(label: "in \(s.days) \(s.weekdaysOnly ? "weekdays" : "days")", at: at(s.weekdaysOnly ? addWeekdays(now, s.days) : cal.date(byAdding: .day, value: s.days, to: now)!, s)))
        let wd = cal.component(.weekday, from: now) // 1 = Sunday
        let toMonday = (9 - wd) % 7 == 0 ? 7 : (9 - wd) % 7
        out.append(Option(label: "next week", at: at(cal.date(byAdding: .day, value: toMonday, to: now)!, s)))
        let toSaturday = wd == 7 ? 7 : 7 - wd
        if wd != 1 && wd != 7 {
            out.append(Option(label: "this weekend", at: at(cal.date(byAdding: .day, value: toSaturday, to: now)!, s)))
        }
        out.append(Option(label: "in 2 weeks", at: at(cal.date(byAdding: .day, value: 14, to: now)!, s)))
        out.append(Option(label: "someday", at: nil))
        return out
    }

    /// The default reminder for an email sent now ("in 2 weekdays at 8:00 AM").
    static func defaultAt(_ s: ReminderSettings, now: Date = .now) -> Date {
        at(s.weekdaysOnly ? addWeekdays(now, s.days) : cal.date(byAdding: .day, value: s.days, to: now)!, s)
    }

    /// "TUE, 8:00 AM", with the date once it is more than a week away; someday is ¯\_(ツ)_/¯.
    static func when(_ date: Date?, tz: String = TimeZone.current.identifier) -> String {
        guard let date else { return "someday" }
        var style = Date.FormatStyle.dateTime.weekday(.abbreviated).hour().minute()
        if date.timeIntervalSinceNow > 6.5 * 86400 || date < .now { style = style.month(.abbreviated).day() }
        style.timeZone = TimeZone(identifier: tz) ?? .current
        return date.formatted(style).uppercased()
    }

    /// lib/remind.ts returnedNote: why your own email is back in the Inbox ("No reply · sent Oct 20"),
    /// while nobody has written since.
    static func returnedNote(_ r: ReminderInfo?, lastFromMe: Bool, now: Date = .now) -> String? {
        guard let r, r.status == "returned", lastFromMe else { return nil }
        let sent = r.since.asDate
        let cal = Calendar.current
        let when = cal.isDate(sent, inSameDayAs: now) ? sent.formatted(date: .omitted, time: .shortened)
            : cal.isDate(sent, equalTo: now, toGranularity: .year) ? sent.formatted(.dateTime.month(.abbreviated).day())
            : sent.formatted(.dateTime.month(.abbreviated).day().year())
        return "\(r.condition == "no_reply" ? "No reply" : "Reminder") · sent \(when)"
    }

    /// lib/remind.ts sentAgo: "Sent Oct 26 · 4 days ago" on a Follow up row.
    static func sentAgo(_ since: Double, now: Date = .now) -> String {
        let sent = since.asDate
        let cal = Calendar.current
        let days = cal.dateComponents([.day], from: cal.startOfDay(for: sent), to: cal.startOfDay(for: now)).day ?? 0
        let ago = days <= 0 ? "today" : days == 1 ? "yesterday" : "\(days) days ago"
        let date = cal.isDate(sent, equalTo: now, toGranularity: .year) ? sent.formatted(.dateTime.month(.abbreviated).day()) : sent.formatted(.dateTime.month(.abbreviated).day().year())
        return "Sent \(date) · \(ago)"
    }

    /// lib/remind.ts waitingOnText: who hasn't answered. One person in full, more by first names.
    static func waitingOn(_ people: [Person], mine: Set<String>) -> String {
        var seen = Set<String>()
        let others = people.filter { p in
            let e = p.email.lowercased()
            guard !e.isEmpty, !mine.contains(e), p.name != "me", !seen.contains(e) else { return false }
            seen.insert(e)
            return true
        }
        if others.count == 1 { return others[0].display }
        let names = others.map(\.first)
        if names.count <= 2 { return names.joined(separator: " and ") }
        return "\(names[0]), \(names[1]) and \(names.count - 2) other\(names.count == 3 ? "" : "s")"
    }

    static func title(_ r: ReminderInfo) -> String {
        let kind = r.auto ? "Auto reminder" : "Reminder"
        if r.status == "returned" { return r.returnedTo == "followup" ? "No reply · moved to Follow up" : "\(kind) returned" }
        return "\(kind) \(r.at == nil ? "someday" : when(r.at?.asDate))\(r.condition == "no_reply" ? " if no reply" : "")"
    }

    // lib/remind.ts needsFollowUp: does the new text ask for an answer?
    private static let asks: [String] = [
        #"\blet (me|us) know\b"#, #"\b(can|could|would|will) you\b"#, #"\bare you (able|available|free|open|interested)\b"#,
        #"\bdo you (have|know|want|think|mind)\b"#,
        #"\b(please|kindly) (send|share|confirm|review|advise|reply|respond|let|sign|approve|check|forward|provide|update|fill)\b"#,
        #"\blooking forward to (hearing|your)\b"#, #"\b(hear|get) back\b"#, #"\bget back to (me|us)\b"#,
        #"\byour (thoughts|availability|feedback|input|approval|answer|reply)\b"#, #"\b(when|what) (works|time works)\b"#,
        #"\b(any|an) update\b"#, #"\bwaiting (for|on) (your|you)\b"#, #"\bfollow(ing)?[- ]up\b"#, #"\bcircle back\b"#,
        #"\bthoughts\b"#, #"\brsvp\b"#, #"\bsign[- ]off\b"#,
    ]

    static func needsFollowUp(_ text: String) -> Bool {
        let t = text.replacingOccurrences(of: #"https?://\S+"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .lowercased().trimmingCharacters(in: .whitespaces)
        if t.isEmpty { return false }
        if t.range(of: #"[a-z0-9)"'”]\s*\?"#, options: .regularExpression) != nil { return true }
        return asks.contains { t.range(of: $0, options: .regularExpression) != nil }
    }
}

/// Initial in a coloured circle, steady per address.
struct Avatar: View {
    var person: Person
    var size: CGFloat = 36

    private static let tints: [Color] = [.green, .teal, .indigo, .orange, .pink, .purple, .brown, .blue, .mint, .cyan]

    var body: some View {
        let tint = Self.tints[person.email.lowercased().unicodeScalars.reduce(0) { $0 + Int($1.value) } % Self.tints.count]
        Text(person.initial)
            .font(.system(size: size * 0.42, weight: .semibold, design: .rounded))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(tint.gradient, in: Circle())
            .accessibilityHidden(true)
    }
}

/// ✓ sent, not opened yet; ✓✓ opened (green). Two checks side by side, as on the Mac.
struct Checks: View {
    var opened: Bool
    var body: some View {
        HStack(spacing: -4) {
            Image(systemName: "checkmark")
            if opened { Image(systemName: "checkmark") }
        }
        .font(.caption2.weight(.bold))
        .foregroundStyle(opened ? Brand.opened : .secondary)
        .accessibilityElement()
        .accessibilityLabel(opened ? "Opened" : "Not opened yet")
    }
}
