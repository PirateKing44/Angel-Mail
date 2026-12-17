// Send later (roadmap UI.14) on the iPhone: the quick picks and the words for a time, the same as
// lib/sendlater.ts (keep the two in step), and the sheet the composer's calendar button opens. The
// server does the rest: POST /api/scheduled saves the draft and sends it at the time.
import SwiftUI

enum SendLater {
    struct Option: Identifiable {
        var id: String { key }
        var key: String
        var label: String
        var at: Date
    }

    private static var cal: Calendar { Calendar.current }

    private static func on(_ day: Date, _ h: Int, _ m: Int = 0) -> Date {
        cal.date(bySettingHour: h, minute: m, second: 0, of: day) ?? day
    }

    /// In 1 hour, this afternoon (before noon), this evening (6:00 PM, while an hour or more ahead),
    /// tomorrow morning (8:00 AM), tomorrow afternoon (1:00 PM), Monday morning (the one after
    /// tomorrow's, when tomorrow is Monday).
    static func presets(now: Date = .now) -> [Option] {
        var out: [Option] = []
        let hour = now.addingTimeInterval(3600)
        out.append(Option(key: "hour", label: "In 1 hour", at: cal.date(bySetting: .second, value: 0, of: hour) ?? hour))
        let afternoon = on(now, 13)
        if afternoon.timeIntervalSince(now) >= 3600 && cal.component(.hour, from: now) < 12 {
            out.append(Option(key: "afternoon", label: "This afternoon", at: afternoon))
        }
        let evening = on(now, 18)
        if evening.timeIntervalSince(now) >= 3600 { out.append(Option(key: "evening", label: "This evening", at: evening)) }
        let tomorrow = cal.date(byAdding: .day, value: 1, to: now)!
        out.append(Option(key: "tomorrow", label: "Tomorrow morning", at: on(tomorrow, 8)))
        out.append(Option(key: "tomorrow-pm", label: "Tomorrow afternoon", at: on(tomorrow, 13)))
        let wd = cal.component(.weekday, from: now) // 1 = Sunday, 2 = Monday
        var ahead = (9 - wd) % 7
        if ahead == 0 { ahead = 7 }
        if ahead == 1 { ahead = 8 }
        out.append(Option(key: "monday", label: "Monday morning", at: on(cal.date(byAdding: .day, value: ahead, to: now)!, 8)))
        return out
    }

    /// "Today, 6:00 PM", "Tomorrow, 8:00 AM", "Friday, 3:00 PM", "Mon, Nov 23, 8:00 AM" (lib/sendlater.ts sendTimeText).
    static func text(_ date: Date, now: Date = .now) -> String {
        let clock = date.formatted(.dateTime.hour().minute())
        let days = cal.dateComponents([.day], from: cal.startOfDay(for: now), to: cal.startOfDay(for: date)).day ?? 0
        if days == 0 { return "Today, \(clock)" }
        if days == 1 { return "Tomorrow, \(clock)" }
        if days > 1 && days < 7 { return "\(date.formatted(.dateTime.weekday(.wide))), \(clock)" }
        var style = Date.FormatStyle.dateTime.weekday(.abbreviated).month(.abbreviated).day()
        if cal.component(.year, from: date) != cal.component(.year, from: now) { style = style.year() }
        return "\(date.formatted(style)), \(clock)"
    }

    /// Tomorrow at 8:00 AM: where the date picker starts.
    static var pickerStart: Date { on(cal.date(byAdding: .day, value: 1, to: .now)!, 8) }
}

/// The email as /api/send takes it, plus when to send it (`at`, ms) and where it was scheduled from.
/// `review`: an agent's draft from Agent drafts, which scheduling decides (it waits there again if
/// taken off the schedule).
struct ScheduleBody: Encodable {
    var mail: OutgoingMail
    var at: Double
    var review: String? = nil
    func encode(to encoder: Encoder) throws {
        try mail.encode(to: encoder)
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(at, forKey: .at)
        try c.encode("iphone", forKey: .via)
        try c.encodeIfPresent(review, forKey: .review)
    }
    enum Keys: String, CodingKey { case at, via, review }
}

/// What scheduling answered: the row and the draft that now holds the email.
struct ScheduledReply: Codable {
    struct Row: Codable { var id: String; var at: Double }
    var scheduled: Row
    var draftId: String
    var attachments: [OutgoingFile]?
}

/// Pick when: the quick picks, or an exact day and time.
struct SendLaterSheet: View {
    @Environment(\.dismiss) private var dismiss
    var current: Date?
    var onPick: (Date) -> Void

    @State private var picked = SendLater.pickerStart
    @State private var now = Date.now

    var body: some View {
        NavigationStack {
            List {
                if let current, current > now {
                    Section {
                        Label("Scheduled for \(SendLater.text(current))", systemImage: "calendar.badge.clock").foregroundStyle(Brand.green)
                    }
                }
                Section {
                    ForEach(SendLater.presets(now: now)) { o in
                        Button {
                            pick(o.at)
                        } label: {
                            HStack {
                                Text(o.label).foregroundStyle(Color.primary)
                                Spacer()
                                Text(SendLater.text(o.at, now: now)).foregroundStyle(.secondary).font(.subheadline)
                            }
                        }
                    }
                }
                Section("Pick a day and time") {
                    DatePicker("When", selection: $picked, in: Date.now.addingTimeInterval(60)..., displayedComponents: [.date, .hourAndMinute])
                        .datePickerStyle(.graphical)
                    Button("Schedule for \(SendLater.text(picked, now: now))") { pick(picked) }
                        .font(.headline)
                        .disabled(picked <= .now)
                }
            }
            .navigationTitle("Send later")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
            .onAppear {
                now = .now
                if let current, current > now { picked = current }
            }
        }
        .presentationDetents([.large])
    }

    private func pick(_ at: Date) {
        guard at > .now else { return }
        Haptics.select()
        dismiss()
        onPick(at)
    }
}
