// Files on the email being written: picked from Photos, the camera or Files, uploaded in the
// background (API/Uploads.swift), shown as chips with progress and ×, and sent with the email.
// A forwarded email's files and a saved draft's files start here already in place.
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

@MainActor @Observable
final class ComposerFiles {
    enum Status { case uploading, ready, failed }

    struct Item: Identifiable {
        var file: OutgoingFile
        var status: Status
        var progress: Double = 0
        var thumbnail: UIImage?
        var id: String { file.id }
    }

    var items: [Item] = []
    /// The inbox the email is sent from; uploads are made for it.
    var account = ""
    @ObservationIgnored private var tasks: [String: Task<Void, Never>] = [:]

    /// Files the server already has. The web composer's pictures in the text become attachments here,
    /// since the native editor keeps text only.
    func start(with files: [OutgoingFile]) {
        items = files.map { f in
            var f = f
            f.inline = false
            return Item(file: f, status: .ready, progress: 1)
        }
    }

    var ready: [OutgoingFile] { items.filter { $0.status == .ready }.map(\.file) }
    var isEmpty: Bool { items.isEmpty }
    var failed: Item? { items.first { $0.status == .failed } }
    private var total: Int { items.filter { $0.status != .failed }.reduce(0) { $0 + $1.file.size } }

    func waitForUploads() async {
        for t in tasks.values { await t.value }
    }

    /// Starts uploading one file; `onError` explains a refusal (over 25 MB) or a failed upload.
    func add(_ data: Data, filename: String, mimeType: String, thumbnail: UIImage? = nil, onError: @escaping (String) -> Void, onReady: @escaping () -> Void) {
        if let over = Uploads.overLimit(total + data.count) {
            onError("\(filename): \(over)")
            return
        }
        let id = "n" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(14).lowercased()
        let file = OutgoingFile(id: id, filename: filename, mimeType: mimeType, size: data.count, inline: false, source: .upload(""))
        items.append(Item(file: file, status: .uploading, thumbnail: thumbnail))
        let inbox = account
        tasks[id] = Task { [weak self] in
            do {
                let source = try await Uploads.upload(data, filename: filename, mimeType: mimeType, account: inbox) { p in
                    Task { @MainActor in self?.update(id) { $0.progress = p } }
                }
                guard let self, !Task.isCancelled else { return }
                if self.items.contains(where: { $0.id == id }) {
                    self.update(id) { $0.file.source = source; $0.status = .ready; $0.progress = 1 }
                    onReady()
                } else if let key = source.key {
                    Uploads.drop([key], account: inbox) // removed while it was uploading
                }
            } catch {
                guard let self, !Task.isCancelled else { return }
                self.update(id) { $0.status = .failed }
                onError("\(filename) didn't upload: \(error.localizedDescription)")
            }
            self?.tasks[id] = nil
        }
    }

    func remove(_ id: String) {
        tasks[id]?.cancel()
        tasks[id] = nil
        if let key = items.first(where: { $0.id == id })?.file.source.key, !key.isEmpty { Uploads.drop([key], account: account) }
        items.removeAll { $0.id == id }
    }

    /// A draft save moved the files into Gmail: keep the composer's ids, take their new place.
    func moved(_ files: [OutgoingFile]) {
        for f in files { update(f.id) { $0.file.source = f.source } }
    }

    func dropAll() {
        for t in tasks.values { t.cancel() }
        tasks = [:]
        Uploads.drop(items.compactMap { $0.file.source.kind == "upload" ? $0.file.source.key : nil }.filter { !$0.isEmpty }, account: account)
    }

    private func update(_ id: String, _ change: (inout Item) -> Void) {
        guard let i = items.firstIndex(where: { $0.id == id }) else { return }
        change(&items[i])
    }

    // MARK: reading picked files

    /// Photos and videos from the library. iPhone photos (HEIC) are sent as JPEG, which every mail
    /// app opens.
    func add(photos: [PhotosPickerItem], onError: @escaping (String) -> Void, onReady: @escaping () -> Void) async {
        for item in photos {
            guard var data = try? await item.loadTransferable(type: Data.self) else {
                onError("Couldn't read that item from Photos")
                continue
            }
            let type = item.supportedContentTypes.first ?? .data
            var ext = type.preferredFilenameExtension ?? "jpg"
            var mime = type.preferredMIMEType ?? "application/octet-stream"
            var thumb: UIImage?
            if type.conforms(to: .image), let image = UIImage(data: data) {
                thumb = image.preparingThumbnail(of: CGSize(width: 96, height: 96))
                if !(type.conforms(to: .jpeg) || type.conforms(to: .png) || type.conforms(to: .gif)), let jpeg = image.jpegData(compressionQuality: 0.85) {
                    data = jpeg
                    ext = "jpg"
                    mime = "image/jpeg"
                }
            }
            let kind = type.conforms(to: .movie) ? "Video" : "Photo"
            add(data, filename: "\(kind) \(Self.stamp()).\(ext)", mimeType: mime, thumbnail: thumb, onError: onError, onReady: onReady)
        }
    }

    func add(camera image: UIImage, onError: @escaping (String) -> Void, onReady: @escaping () -> Void) {
        guard let data = image.jpegData(compressionQuality: 0.85) else { return onError("Couldn't save the photo") }
        add(data, filename: "Photo \(Self.stamp()).jpg", mimeType: "image/jpeg", thumbnail: image.preparingThumbnail(of: CGSize(width: 96, height: 96)), onError: onError, onReady: onReady)
    }

    func add(files urls: [URL], onError: @escaping (String) -> Void, onReady: @escaping () -> Void) {
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else {
                onError("Couldn't read \(url.lastPathComponent)")
                continue
            }
            let type = UTType(filenameExtension: url.pathExtension) ?? .data
            let thumb = type.conforms(to: .image) ? UIImage(data: data)?.preparingThumbnail(of: CGSize(width: 96, height: 96)) : nil
            add(data, filename: url.lastPathComponent, mimeType: type.preferredMIMEType ?? "application/octet-stream", thumbnail: thumb, onError: onError, onReady: onReady)
        }
    }

    private static func stamp() -> String {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd 'at' HH.mm.ss"
        return f.string(from: .now)
    }
}

/// The files under the text: icon or thumbnail, name, size (or progress), and × to remove.
struct FileChips: View {
    var files: ComposerFiles

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(files.items) { item in
                    HStack(spacing: 10) {
                        Group {
                            if let t = item.thumbnail {
                                Image(uiImage: t).resizable().scaledToFill()
                            } else {
                                Image(systemName: Self.icon(item.file.mimeType)).font(.title3).foregroundStyle(Brand.green)
                            }
                        }
                        .frame(width: 30, height: 30)
                        .clipShape(RoundedRectangle(cornerRadius: 6))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.file.filename).font(.footnote.weight(.medium)).lineLimit(1)
                            switch item.status {
                            case .uploading:
                                ProgressView(value: item.progress).tint(Brand.green).frame(width: 90)
                            case .failed:
                                Text("Didn't upload").font(.caption2).foregroundStyle(.red)
                            case .ready:
                                Text(Fmt.size(item.file.size)).font(.caption2).foregroundStyle(.secondary)
                            }
                        }
                        Button {
                            withAnimation(.snappy) { files.remove(item.id) }
                            Haptics.tap()
                        } label: {
                            Image(systemName: "xmark").font(.caption.weight(.semibold)).frame(width: 32, height: 32)
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(.secondary)
                        .accessibilityLabel("Remove \(item.file.filename)")
                    }
                    .padding(.leading, 10)
                    .padding(.vertical, 6)
                    .frame(maxWidth: 240, alignment: .leading)
                    .background(.quaternary.opacity(0.6), in: RoundedRectangle(cornerRadius: 12))
                    .overlay {
                        if item.status == .failed { RoundedRectangle(cornerRadius: 12).stroke(.red.opacity(0.5)) }
                    }
                }
            }
        }
        .scrollClipDisabled()
    }

    static func icon(_ mime: String) -> String {
        let t = mime.lowercased()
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

/// The system camera, for Take Photo.
struct CameraPicker: UIViewControllerRepresentable {
    var onPick: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    static var available: Bool { UIImagePickerController.isSourceTypeAvailable(.camera) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let p = UIImagePickerController()
        p.sourceType = .camera
        p.delegate = context.coordinator
        return p
    }

    func updateUIViewController(_: UIImagePickerController, context _: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: CameraPicker
        init(_ parent: CameraPicker) { self.parent = parent }
        func imagePickerController(_: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let image = info[.originalImage] as? UIImage { parent.onPick(image) }
            parent.dismiss()
        }
        func imagePickerControllerDidCancel(_: UIImagePickerController) { parent.dismiss() }
    }
}
