// Copyright (c) 2026 anyplan. All Rights Reserved.
// Proprietary and confidential.
//
// 맥 앱은 현장 엔진을 켜고, 이미 있는 웹 화면(HTTP 8080)을 엽니다.
// 콘솔 제어와 소리 분석은 엔진이 합니다.

import Foundation

final class EngineHost {
    static let fieldURL = URL(string: "http://127.0.0.1:8080/")!
    private let bookmarkKey = "smartmix.projectBookmark"
    private let rootKey = "smartmix.projectRoot"
    private var process: Process?
    private var accessedRoot: URL?
    private(set) var startedByApp = false

    func ensureRunning(completion: @escaping (Result<Void, Error>) -> Void) {
        probeUntilAlive(url: Self.fieldURL, attempt: 0, attempts: 4) { [weak self] alive in
            guard let self else { return }
            if alive {
                completion(.success(()))
                return
            }
            do {
                try self.startEngine()
            } catch {
                completion(.failure(error))
                return
            }
            self.waitUntilReady(url: Self.fieldURL, attempt: 0, completion: completion)
        }
    }

    // 엔진이 없는 맥은 다른 맥의 현장 화면 주소만 확인합니다.
    func probeField(url: URL, completion: @escaping (Bool) -> Void) {
        probe(url: url, completion: completion)
    }

    // 샌드박스가 기본 경로를 막아도, 사용자가 고른 폴더로 엔진을 켤 수 있게 합니다.
    func rememberProjectRoot(_ url: URL) throws {
        let started = url.startAccessingSecurityScopedResource()
        defer {
            if started { url.stopAccessingSecurityScopedResource() }
        }
        guard projectIsUsable(url) else {
            throw EngineHostError.missingProject
        }
        let data = try url.bookmarkData(
            options: .withSecurityScope,
            includingResourceValuesForKeys: nil,
            relativeTo: nil
        )
        UserDefaults.standard.set(data, forKey: bookmarkKey)
        UserDefaults.standard.set(url.path, forKey: rootKey)
    }

    func stopIfStartedByApp() {
        guard startedByApp, let process, process.isRunning else { return }
        process.terminate()
        self.process = nil
        startedByApp = false
        stopAccessingRoot()
    }

    private func probeUntilAlive(url: URL, attempt: Int, attempts: Int, completion: @escaping (Bool) -> Void) {
        probe(url: url) { [weak self] alive in
            if alive || attempt + 1 >= attempts {
                completion(alive)
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                self?.probeUntilAlive(url: url, attempt: attempt + 1, attempts: attempts, completion: completion)
            }
        }
    }

    private func probe(url: URL, completion: @escaping (Bool) -> Void) {
        var request = URLRequest(url: url)
        request.timeoutInterval = 1.5
        URLSession.shared.dataTask(with: request) { _, response, _ in
            let ok = (response as? HTTPURLResponse).map { (200..<500).contains($0.statusCode) } ?? false
            DispatchQueue.main.async { completion(ok) }
        }.resume()
    }

    private func waitUntilReady(url: URL, attempt: Int, completion: @escaping (Result<Void, Error>) -> Void) {
        probe(url: url) { [weak self] alive in
            if alive {
                completion(.success(()))
                return
            }
            if attempt >= 40 {
                completion(.failure(EngineHostError.timeout))
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                self?.waitUntilReady(url: url, attempt: attempt + 1, completion: completion)
            }
        }
    }

    private func startEngine() throws {
        let root = try findProjectRoot()
        beginAccessing(root)
        UserDefaults.standard.set(root.path, forKey: rootKey)

        let node = try findNode()
        let watchdog = root.appendingPathComponent("engine/dist/watchdog.js")
        if !FileManager.default.isReadableFile(atPath: watchdog.path) {
            try buildProject(root: root, node: node)
        }
        guard FileManager.default.isReadableFile(atPath: watchdog.path) else {
            throw EngineHostError.missingBuild
        }

        let process = Process()
        process.executableURL = node
        process.arguments = [watchdog.path]
        process.currentDirectoryURL = root
        var env = ProcessInfo.processInfo.environment
        let extras = ["/opt/homebrew/bin", "/usr/local/bin", realHomeDirectory().appendingPathComponent(".local/bin").path]
        let path = (extras + [env["PATH"] ?? ""]).joined(separator: ":")
        env["PATH"] = path
        process.environment = env
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        self.process = process
        startedByApp = true
    }

    private func buildProject(root: URL, node: URL) throws {
        let pnpm = try findPnpm()
        let process = Process()
        process.executableURL = pnpm
        process.arguments = ["build"]
        process.currentDirectoryURL = root
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:\(realHomeDirectory().appendingPathComponent(".local/bin").path):" + (env["PATH"] ?? "")
        process.environment = env
        try process.run()
        process.waitUntilExit()
        if process.terminationStatus != 0 {
            throw EngineHostError.buildFailed
        }
        _ = node
    }

    private func findProjectRoot() throws -> URL {
        var candidates: [URL] = []
        if let bookmarked = restoreBookmark() {
            candidates.append(bookmarked)
        }
        if let env = ProcessInfo.processInfo.environment["SMART_MIX_ROOT"], !env.isEmpty {
            candidates.append(URL(fileURLWithPath: env, isDirectory: true))
        }
        if let saved = UserDefaults.standard.string(forKey: rootKey), !saved.isEmpty {
            candidates.append(URL(fileURLWithPath: saved, isDirectory: true))
        }
        // 샌드박스의 NSHomeDirectory()는 앱 상자이므로, 실제 사용자 홈을 봅니다.
        candidates.append(realHomeDirectory().appendingPathComponent("Dev/Smart-Mix"))
        var walk = Bundle.main.bundleURL
        for _ in 0..<8 {
            candidates.append(walk)
            walk.deleteLastPathComponent()
        }

        var sawUnreadable = false
        for url in candidates {
            beginAccessing(url)
            if projectIsUsable(url) {
                return url
            }
            if projectExists(url) {
                sawUnreadable = true
            }
        }
        if sawUnreadable {
            throw EngineHostError.unreadableProject
        }
        throw EngineHostError.missingProject
    }

    private func projectExists(_ url: URL) -> Bool {
        let marker = url.appendingPathComponent("package.json")
        let engine = url.appendingPathComponent("engine")
        return FileManager.default.fileExists(atPath: marker.path)
            && FileManager.default.fileExists(atPath: engine.path)
    }

    private func projectIsUsable(_ url: URL) -> Bool {
        let marker = url.appendingPathComponent("package.json")
        let engine = url.appendingPathComponent("engine")
        return FileManager.default.isReadableFile(atPath: marker.path)
            && FileManager.default.isReadableFile(atPath: engine.path)
    }

    private func restoreBookmark() -> URL? {
        guard let data = UserDefaults.standard.data(forKey: bookmarkKey) else { return nil }
        var stale = false
        guard let url = try? URL(
            resolvingBookmarkData: data,
            options: [.withSecurityScope],
            relativeTo: nil,
            bookmarkDataIsStale: &stale
        ) else {
            return nil
        }
        if stale, let refreshed = try? url.bookmarkData(options: .withSecurityScope, includingResourceValuesForKeys: nil, relativeTo: nil) {
            UserDefaults.standard.set(refreshed, forKey: bookmarkKey)
        }
        return url
    }

    private func beginAccessing(_ url: URL) {
        if accessedRoot?.path == url.path { return }
        stopAccessingRoot()
        if url.startAccessingSecurityScopedResource() {
            accessedRoot = url
        }
    }

    private func stopAccessingRoot() {
        accessedRoot?.stopAccessingSecurityScopedResource()
        accessedRoot = nil
    }

    // 샌드박스에서는 NSHomeDirectory()가 앱 상자 안을 가리키므로, 실제 사용자 홈을 씁니다.
    private func realHomeDirectory() -> URL {
        if let pw = getpwuid(getuid()) {
            return URL(fileURLWithPath: String(cString: pw.pointee.pw_dir), isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser
    }

    private func findNode() throws -> URL {
        try findTool(named: "node")
    }

    private func findPnpm() throws -> URL {
        try findTool(named: "pnpm")
    }

    private func findTool(named: String) throws -> URL {
        let paths = [
            "/opt/homebrew/bin/\(named)",
            "/usr/local/bin/\(named)",
            realHomeDirectory().appendingPathComponent(".local/bin/\(named)").path,
        ]
        for path in paths where FileManager.default.isExecutableFile(atPath: path) {
            return URL(fileURLWithPath: path)
        }
        throw EngineHostError.missingTool(named)
    }
}

enum EngineHostError: LocalizedError {
    case missingProject
    case unreadableProject
    case missingBuild
    case missingTool(String)
    case buildFailed
    case timeout

    var errorDescription: String? {
        switch self {
        case .missingProject:
            return "이 맥에는 현장 엔진이 없습니다. 엔진이 켜진 맥의 주소를 넣거나, Dev/Smart-Mix 폴더를 고르세요."
        case .unreadableProject:
            return "Smart-Mix 폴더는 있지만 앱이 읽지 못했습니다. 아래 단추로 이 맥의 Dev/Smart-Mix를 고르세요."
        case .missingBuild:
            return "현장 엔진 빌드 파일이 없습니다. 프로젝트 폴더에서 pnpm build를 실행하세요."
        case .missingTool(let name):
            return "\(name)을 찾지 못했습니다. Node.js와 pnpm을 설치하세요."
        case .buildFailed:
            return "화면과 엔진 빌드에 실패했습니다."
        case .timeout:
            return "현장 엔진이 제시간에 켜지지 않았습니다."
        }
    }

    var needsProjectChoice: Bool {
        switch self {
        case .missingProject, .unreadableProject:
            return true
        default:
            return false
        }
    }
}
