// Create a Meeting (B and ⌘K "Create a Meeting" on the Mac; "Create a Meeting" in a conversation's
// ••• menu here): an event filled in from the conversation. The server reads
// the thread (POST /api/meeting, lib/meeting.ts): guests, the time someone proposed ("next
// Wednesday at 1:00 pm", marked "From the email"), a place, video. Every field can be changed;
// POST /api/events creates the event on this inbox's calendar and Google emails the invites.
import SwiftUI

struct MeetingSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(MailStore.self) private var mail
    @Environment(\.dismiss) private var dismiss
    let thread: MailThread

    enum Video: String, CaseIterable, Identifiable, Codable {
        case none, meet, zoom
        var id: String { rawValue }
        var label: String { self == .none ? "None" : self == .meet ? "Google Meet" : "Zoom" }
    }

    struct Prefill: Decodable {
        struct When: Decodable { var date: String; var time: String?; var end: String?; var timezone: String?; var phrase: String }
        struct Place: Decodable { var location: String; var inPerson: Bool; var video: Video? }
        struct Slot: Decodable { var date: String; var time: String }
        var title: String
        var guests: [Person]
        var when: When?
        var place: Place
        var video: Video
        var slot: Slot?
        var timezone: String
    }

    struct DayEvent: Decodable, Identifiable { var id: String; var title: String; var start: Double; var end: Double; var allDay: Bool; var busy: Bool }

    @State private var loaded = false
    @State private var title = ""
    @State private var guests: [Person] = []
    @State private var people: [Person] = []
    @State private var guestText = ""
    @State private var zone = TimeZone.current
    @State private var start = Date()
    @State private var end = Date().addingTimeInterval(1800)
    @State private var video: Video = .zoom
    @State private var location = ""
    @State private var note = ""
    @State private var fromEmail: String? // "From the email: “next Wednesday at 1:00 pm”", until the owner changes the time
    @State private var freeSlot = false
    @State private var emailPlace = ""
    @State private var day: [DayEvent]? = nil
    @State private var sender = "" // the inbox the invite comes from (and whose calendar it goes on)
    @State private var busy = false
    @State private var error: String?
    @State private var needsAccess = false
    /// Connect Zoom (UI.24): /api/zoom's answer (nil on a server without it), and whether the owner
    /// picked the video themselves (Zoom chosen only by default becomes Google Meet until connected).
    @State private var zoom: ZoomStatus?
    @State private var videoPicked = false
    @State private var emailNamedVideo = false
    @State private var connecting = false
    @FocusState private var guestFocus: Bool

    private static let zones = ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "Pacific/Honolulu", "Europe/London", "Europe/Paris", "Asia/Kolkata", "Australia/Sydney", "UTC"]
    private var zoneChoices: [String] {
        var list = Self.zones
        for z in [TimeZone.current.identifier, zone.identifier] where !list.contains(z) { list.insert(z, at: 0) }
        return list
    }

    private var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        return c
    }
    private var minutes: Int { Int(end.timeIntervalSince(start) / 60) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Title", text: $title).font(.headline)
                    RecipientField(label: "", people: $guests, text: $guestText, suggestions: people, removable: true, focused: $guestFocus)
                }
                Section {
                    DatePicker("Starts", selection: Binding(get: { start }, set: { moveStart($0) }), displayedComponents: [.date, .hourAndMinute])
                    DatePicker("Ends", selection: Binding(get: { end }, set: { end = $0; edited() }), in: start.addingTimeInterval(300)..., displayedComponents: [.hourAndMinute])
                    Picker("Length", selection: Binding(get: { minutes }, set: { end = start.addingTimeInterval(Double($0) * 60); edited() })) {
                        ForEach([(15, "15m"), (30, "30m"), (60, "1h"), (90, "90m"), (120, "2h")], id: \.0) { m in
                            Text(m.1).tag(m.0)
                        }
                        if ![15, 30, 60, 90, 120].contains(minutes) { Text("\(minutes)m").tag(minutes) }
                    }
                    .pickerStyle(.segmented)
                    Picker("Time zone", selection: Binding(get: { zone.identifier }, set: { changeZone($0) })) {
                        ForEach(zoneChoices, id: \.self) { z in
                            Text(zoneLabel(z)).tag(z)
                        }
                    }
                    if let fromEmail {
                        Label(fromEmail, systemImage: "sparkles")
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(Color.accentColor)
                    } else if freeSlot {
                        Label("No time in the email: next free slot", systemImage: "calendar")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .environment(\.timeZone, zone)
                Section {
                    Picker("Video", selection: Binding(get: { video }, set: { video = $0; videoPicked = true })) {
                        ForEach(Video.allCases) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .listRowSeparator(.hidden)
                    if zoomBlocked {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(zoom?.canConnect == true ? "Connect your Zoom account to add a Zoom link." : "Zoom isn't set up on this server. Pick Google Meet or None.")
                                .font(.footnote)
                            if zoom?.canConnect == true {
                                Button {
                                    Task { await connectZoom() }
                                } label: {
                                    Label(connecting ? "Connecting…" : "Connect Zoom", systemImage: "video.badge.plus")
                                }
                                .buttonStyle(.borderedProminent)
                                .disabled(connecting)
                            }
                        }
                        .listRowSeparator(.hidden)
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        TextField("Location or room", text: $location)
                        if !location.isEmpty && location == emailPlace {
                            Label("From the email", systemImage: "sparkles").font(.caption).foregroundStyle(Color.accentColor)
                        }
                    }
                    TextField("Agenda or notes", text: $note, axis: .vertical).lineLimit(2...5)
                } footer: {
                    Text(footer)
                }
                Section {
                    if app.accounts.count > 1 {
                        Picker("Invite from", selection: $sender) {
                            ForEach(app.accounts, id: \.email) { a in
                                Text(a.email).tag(a.email)
                            }
                        }
                    } else {
                        LabeledContent("Invite from", value: sender)
                    }
                } footer: {
                    Text("The event goes on this inbox's Google Calendar and the invites come from it.")
                }
                daySection
                if needsAccess {
                    Section {
                        Button("Allow calendar access") { app.allowCalendar(for: sender) }
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Create a Meeting")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await create() }
                    } label: {
                        if busy { ProgressView() } else { Text(guests.isEmpty ? "Create" : "Send Invites") }
                    }
                    .buttonStyle(.glassProminent)
                    .disabled(busy || !loaded)
                }
            }
            .overlay {
                if !loaded { ProgressView().controlSize(.large) }
            }
        }
        .task { await load() }
        .task { await loadZoom() }
        .task(id: dayKey) { await loadDay() }
    }

    // MARK: What's already on the calendar that day

    private var dayKey: String { loaded ? "\(dayString(start))|\(zone.identifier)|\(sender)" : "" }

    @ViewBuilder private var daySection: some View {
        Section {
            if let day {
                let timed = day.filter { !$0.allDay }
                ForEach(day.filter(\.allDay)) { e in
                    Text(e.title).font(.subheadline).foregroundStyle(.secondary)
                }
                ForEach(rows(timed), id: \.id) { row in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(row.time).font(.caption.monospacedDigit()).foregroundStyle(row.isNew ? Color.accentColor : .secondary).frame(width: 64, alignment: .leading)
                        Text(row.title).font(row.isNew ? .subheadline.weight(.semibold) : .subheadline).foregroundStyle(row.isNew ? Color.accentColor : (row.busy ? .primary : .secondary)).lineLimit(1)
                        Spacer(minLength: 0)
                        if row.clash { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange).font(.caption) }
                    }
                    .listRowBackground(row.isNew ? Color.accentColor.opacity(0.1) : nil)
                }
            } else {
                HStack { ProgressView(); Text("Loading your calendar…").foregroundStyle(.secondary) }
            }
        } header: {
            Text(start.formatted(Date.FormatStyle(date: .complete, time: .omitted, timeZone: zone)))
        } footer: {
            if clashes { Text("Overlaps another event.").foregroundStyle(.orange) }
        }
    }

    private struct Row { var id: String; var time: String; var title: String; var busy: Bool; var isNew: Bool; var clash: Bool }

    private func rows(_ events: [DayEvent]) -> [Row] {
        let t = Date.FormatStyle(date: .omitted, time: .shortened, timeZone: zone)
        var out = events.map { e in
            Row(id: e.id, time: Date(timeIntervalSince1970: e.start / 1000).formatted(t), title: e.title, busy: e.busy, isNew: false, clash: e.busy && overlaps(e))
        }
        let me = Row(id: "new", time: start.formatted(t), title: title.isEmpty ? "New meeting" : title, busy: true, isNew: true, clash: false)
        let at = events.firstIndex { $0.start / 1000 > start.timeIntervalSince1970 } ?? events.count
        out.insert(me, at: at)
        return out
    }

    private func overlaps(_ e: DayEvent) -> Bool { e.start / 1000 < end.timeIntervalSince1970 && e.end / 1000 > start.timeIntervalSince1970 }
    private var clashes: Bool { (day ?? []).contains { !$0.allDay && $0.busy && overlaps($0) } }

    private func loadDay() async {
        guard loaded else { return }
        let from = calendar.startOfDay(for: start)
        let ms = Int(from.timeIntervalSince1970 * 1000)
        struct R: Decodable { var events: [DayEvent] }
        day = nil
        do {
            let r: R = try await APIClient.shared.get("/api/events?from=\(ms)&to=\(ms + 86_400_000)", account: sender)
            day = r.events
        } catch let e as APIError where e.status == 403 {
            needsAccess = true
            day = []
        } catch {
            day = []
        }
    }

    // MARK: Filling in

    private func load() async {
        guard !loaded else { return }
        sender = app.account
        let mine = app.myAddresses
        var seen = Set<String>()
        people = thread.messages.filter { !$0.isReminderNote }.flatMap { [$0.from] + $0.to + $0.cc }.filter { !mine.contains($0.id) && seen.insert($0.id).inserted }
        guests = people
        title = thread.subject.replacingOccurrences(of: #"^((re|fwd?|fw)\s*:\s*)+"#, with: "", options: [.regularExpression, .caseInsensitive])
        start = Self.tomorrowAt10()
        end = start.addingTimeInterval(1800)
        struct M: Encodable { var from: Person; var to: [Person]; var cc: [Person]; var date: Double; var text: String }
        struct Body: Encodable { var subject: String; var timezone: String; var messages: [M] }
        let msgs = thread.messages.filter { !$0.isReminderNote }.map { M(from: $0.from, to: $0.to, cc: $0.cc, date: $0.date, text: $0.text) }
        do {
            let p: Prefill = try await APIClient.shared.post("/api/meeting", Body(subject: thread.subject, timezone: TimeZone.current.identifier, messages: msgs))
            apply(p)
        } catch {
            // An older server without /api/meeting: thread guests, tomorrow at 10, Zoom (as before).
        }
        loaded = true
    }

    private func apply(_ p: Prefill) {
        title = p.title
        guests = p.guests
        people = p.guests
        zone = TimeZone(identifier: p.timezone) ?? .current
        video = p.video
        emailNamedVideo = p.place.video != nil
        preferMeetIfNoZoom()
        location = p.place.location
        emailPlace = p.place.location
        if let w = p.when {
            let t = w.time ?? p.slot.flatMap { $0.date == w.date ? $0.time : nil } ?? "10:00"
            if let s = wall(w.date, t) {
                start = s
                end = w.end.flatMap { wall(w.date, $0) }.flatMap { $0 > s ? $0 : nil } ?? s.addingTimeInterval(1800)
            }
            fromEmail = "From the email: “\(w.phrase)”\(w.time == nil ? " (no time given)" : "")"
        } else if let slot = p.slot, let s = wall(slot.date, slot.time) {
            start = s
            end = s.addingTimeInterval(1800)
            freeSlot = true
        }
    }

    /// "2026-11-04" + "13:00" in the meeting's time zone.
    private func wall(_ date: String, _ time: String) -> Date? {
        let d = date.split(separator: "-").compactMap { Int($0) }
        let t = time.split(separator: ":").compactMap { Int($0) }
        guard d.count == 3, t.count == 2 else { return nil }
        return calendar.date(from: DateComponents(year: d[0], month: d[1], day: d[2], hour: t[0], minute: t[1]))
    }

    private static func tomorrowAt10() -> Date {
        let cal = Calendar.current
        let tomorrow = cal.date(byAdding: .day, value: 1, to: .now)!
        return cal.date(bySettingHour: 10, minute: 0, second: 0, of: tomorrow) ?? tomorrow
    }

    // MARK: Editing

    private func edited() {
        fromEmail = nil
        freeSlot = false
    }

    /// The end moves with the start, keeping the length (as Calendar does).
    private func moveStart(_ d: Date) {
        let length = max(300, end.timeIntervalSince(start))
        start = d
        end = d.addingTimeInterval(length)
        edited()
    }

    /// A new zone keeps the times as typed (1:00 PM stays 1:00 PM, now in that zone).
    private func changeZone(_ id: String) {
        guard let z = TimeZone(identifier: id) else { return }
        let old = calendar
        let s = old.dateComponents([.year, .month, .day, .hour, .minute], from: start)
        let e = old.dateComponents([.year, .month, .day, .hour, .minute], from: end)
        zone = z
        if let ns = calendar.date(from: s), let ne = calendar.date(from: e) {
            start = ns
            end = ne
        }
        edited()
    }

    private func zoneLabel(_ id: String) -> String {
        let z = TimeZone(identifier: id) ?? .current
        let city = id.split(separator: "/").last.map { $0.replacingOccurrences(of: "_", with: " ") } ?? id
        return "\(city) (\(z.abbreviation(for: start) ?? id))"
    }

    private func dayString(_ d: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    private func timeString(_ d: Date) -> String {
        let c = calendar.dateComponents([.hour, .minute], from: d)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }

    private var footer: String {
        let all = guests.count
        let what = video == .zoom ? ", with a new Zoom link" : video == .meet ? ", with a new Google Meet link" : ""
        return all == 0 ? "No guests: the event goes on \(sender)'s calendar only." : "Google Calendar emails the invite from \(sender) to \(all == 1 ? guests[0].display : "all \(all) guests")\(what)."
    }

    // MARK: Zoom

    private var zoomBlocked: Bool { video == .zoom && zoom.map { !$0.usable } == true }

    private func loadZoom() async {
        zoom = try? await APIClient.shared.get("/api/zoom")
        preferMeetIfNoZoom()
    }

    private func preferMeetIfNoZoom() {
        if video == .zoom, !videoPicked, !emailNamedVideo, let z = zoom, !z.usable { video = .meet }
    }

    private func connectZoom() async {
        connecting = true
        defer { connecting = false }
        error = nil
        if await app.connectZoom() { Haptics.success() }
        await loadZoom()
    }

    // MARK: Creating

    private func create() async {
        struct Body: Encodable {
            var title, date, time, endDate, endTime, timezone: String
            var guests: [String]
            var video: Video
            var location, note: String
            var zoom: Bool // servers from before Create a Meeting read these two instead of video and the end
            var durationMin: Int
        }
        struct R: Codable { var ok: Bool?; var joinUrl: String? }
        if mail.lookOnly { return error = "Look-only mode: nothing created." }
        let typed = parsePeople(guestText).filter { validEmail($0.email) }
        if let bad = guests.first(where: { !validEmail($0.email) }) { return error = "\"\(bad.email)\" isn't an email address. Remove it or fix it." }
        guard minutes >= 5 else { return error = "The meeting has to end after it starts." }
        if zoomBlocked { return error = zoom?.canConnect == true ? "Connect Zoom first, or pick Google Meet." : "Zoom isn't set up on this server. Pick Google Meet or None." }
        busy = true
        defer { busy = false }
        Haptics.tap()
        do {
            let r: R = try await APIClient.shared.post("/api/events", Body(
                title: title, date: dayString(start), time: timeString(start), endDate: dayString(end), endTime: timeString(end), timezone: zone.identifier,
                guests: (guests + typed).map(\.full), video: video, location: location, note: note, zoom: video == .zoom, durationMin: minutes
            ), account: sender)
            Haptics.success()
            dismiss()
            let n = guests.count + typed.count
            let with = video == .zoom && r.joinUrl != nil ? " with Zoom" : video == .meet && r.joinUrl != nil ? " with Google Meet" : ""
            mail.show(n == 0 ? "Meeting created\(with)" : "Meeting created\(with) · invites sent to \(n) \(n == 1 ? "guest" : "guests")")
        } catch let e as APIError where e.status == 403 {
            needsAccess = true
            error = e.message
        } catch let e as APIError where e.status == 409 {
            error = e.message
            await loadZoom()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// /api/zoom (lib/zoomauth.ts ZoomStatus, keep the two in step): can a meeting get a Zoom link now,
/// is there a Connect Zoom button, which Zoom account is connected. Never a token.
struct ZoomStatus: Decodable {
    struct Connected: Decodable { var email: String }
    var usable: Bool
    var canConnect: Bool
    var connected: Connected?
}
