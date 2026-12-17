// A calendar invitation in an email: when, where, the Zoom link, and Yes / Maybe / No, answered on
// the inbox's Google Calendar through /api/rsvp (which tells the organizer).
import SwiftUI

struct InviteCard: View {
    @Environment(AppModel.self) private var app
    @Environment(Router.self) private var router
    var invite: Invite
    var account: String
    @State private var answer: String?
    @State private var busy = false
    @State private var needsAccess = false
    @State private var error: String?

    private var cancelled: Bool { invite.status == "CANCELLED" || invite.method == "CANCEL" }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 12) {
                VStack(spacing: 0) {
                    Text(invite.start.asDate.formatted(.dateTime.month(.abbreviated)).uppercased())
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 2)
                        .background(Color.red)
                    Text(invite.start.asDate.formatted(.dateTime.day()))
                        .font(.title2.weight(.semibold))
                        .padding(.vertical, 2)
                }
                .frame(width: 48)
                .background(Brand.card)
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(.quaternary))
                VStack(alignment: .leading, spacing: 3) {
                    Text(invite.summary).font(.headline).strikethrough(cancelled)
                    Text(when).font(.subheadline).foregroundStyle(.secondary)
                    if let o = invite.organizer {
                        Text("From \(o.display)").font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            if cancelled {
                Label("This event was cancelled", systemImage: "calendar.badge.minus").font(.subheadline).foregroundStyle(.red)
            }
            if let join = URL(string: invite.conferenceUrl), !invite.conferenceUrl.isEmpty {
                Button {
                    UIApplication.shared.open(join)
                } label: {
                    Label(join.host()?.contains("zoom") == true ? "Join Zoom" : "Join", systemImage: "video.fill")
                        .font(.subheadline.weight(.semibold))
                }
                .buttonStyle(.bordered)
            } else if !invite.location.isEmpty {
                Label(invite.location, systemImage: "mappin.and.ellipse").font(.subheadline).foregroundStyle(.secondary)
            }
            if !invite.attendees.isEmpty {
                Text("\(invite.attendees.count) \(invite.attendees.count == 1 ? "guest" : "guests"): \(invite.attendees.prefix(4).map { Person(name: $0.name, email: $0.email).first }.joined(separator: ", "))\(invite.attendees.count > 4 ? "…" : "")")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if !cancelled && invite.method != "REPLY" {
                Divider()
                if needsAccess {
                    Button {
                        app.allowCalendar(for: account)
                    } label: {
                        Label("Allow calendar access to answer", systemImage: "calendar.badge.exclamationmark")
                    }
                    .font(.subheadline)
                } else {
                    HStack(spacing: 8) {
                        Text("Going?").font(.subheadline.weight(.medium))
                        Spacer()
                        rsvp("Yes", "accepted")
                        rsvp("Maybe", "tentative")
                        rsvp("No", "declined")
                    }
                }
                if let error { Text(error).font(.caption).foregroundStyle(.red) }
            }
        }
        .padding(12)
        .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 14))
        .task(id: invite.uid) { await load() }
    }

    private var when: String {
        let s = invite.start.asDate, e = invite.end.asDate
        if invite.allDay { return s.formatted(.dateTime.weekday(.wide).month(.wide).day()) + ", all day" }
        return s.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day().hour().minute()) + " – " + e.formatted(date: .omitted, time: .shortened)
    }

    private func rsvp(_ title: String, _ value: String) -> some View {
        Button(title) { Task { await respond(value) } }
            .font(.subheadline.weight(.semibold))
            .buttonStyle(.bordered)
            .tint(answer == value ? Brand.green : .primary)
            .disabled(busy)
            .overlay(alignment: .topTrailing) {
                if answer == value { Image(systemName: "checkmark.circle.fill").font(.caption).foregroundStyle(Brand.green).offset(x: 4, y: -4) }
            }
    }

    private struct Status: Codable { var found: Bool?; var status: String? }
    private struct RSVPBody: Encodable { var uid: String; var response: String }

    private func load() async {
        answer = invite.myStatus
        do {
            let r: Status = try await APIClient.shared.get("/api/rsvp?uid=\(invite.uid.urlQuery)", account: account)
            if let s = r.status, s != "needsAction" { answer = s }
        } catch let e as APIError where e.status == 403 {
            needsAccess = true
        } catch {}
    }

    private func respond(_ value: String) async {
        if UserDefaults.standard.bool(forKey: "SMLookOnly") { return error = "Look-only mode: no answer sent." }
        busy = true
        defer { busy = false }
        let before = answer
        answer = value
        Haptics.tap()
        do {
            let r: Status = try await APIClient.shared.post("/api/rsvp", RSVPBody(uid: invite.uid, response: value), account: account)
            answer = r.status ?? value
            error = nil
        } catch let e as APIError where e.status == 403 {
            answer = before
            needsAccess = true
        } catch {
            answer = before
            self.error = error.localizedDescription
        }
    }
}
