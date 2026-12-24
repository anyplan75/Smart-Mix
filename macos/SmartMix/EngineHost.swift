// Copyright (c) 2026 anyplan. All Rights Reserved.
// Proprietary and confidential.
//
// 맥 앱은 현장 엔진을 켜고, 이미 있는 웹 화면(HTTP 8080)을 엽니다.
// 콘솔 제어와 소리 분석은 엔진이 합니다.

import Foundation

final class EngineHost {
    static let fieldURL = URL(string: "http://127.0.0.1:8080/")!
    private var process: Process?
    private(set) var startedByApp = false

    func ensureRunning(completion: @escaping (Result<Void, Error>) -> Void) {
        probe { [weak self] alive in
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
            self.waitUntilReady(attempt: 0, completion: completion)
        }
    }

    func stopIfStartedByApp() {
        guard startedByApp, let process, process.isRunning else { return }
        process.terminate()
        self.process = nil
        startedByApp = false
    }

    private func probe(completion: @escaping (Bool) -> Void) {
        var request = URLRequest(url: Self.fieldURL)
        request.timeoutInterval = 1.2
        URLSession.shared.dataTask(with: request) { _, response, _ in
            let ok = (response as? HTTPURLResponse).map { (200..<500).contains($0.statusCode) } ?? false
            DispatchQueue.main.async { completion(ok) }
        }.resume()
    }

    private func waitUntilReady(attempt: Int, completion: @escaping (Result<Void, Error>) -> Void) {
        probe { [weak self] alive in
            if alive {
                completion(.success(()))
                return
            }
            if attempt >= 40 {
                completion(.failure(EngineHostError.timeout))
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                self?.waitUntilReady(attempt: attempt + 1, completion: completion)
            }
        }
    }

    private func startEngine() throws {
        let root = try findProjectRoot()
        UserDefaults.standard.set(root.path, forKey: "smartmix.projectRoot")

        let node = try findNode()
        let watchdog = root.appendingPathComponent("engine/dist/watchdog.js")
        if !FileManager.default.fileExists(atPath: watchdog.path) {
            try buildProject(root: root, node: node)
        }
        guard FileManager.default.fileExists(atPath: watchdog.path) else {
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
        if let env = ProcessInfo.processInfo.environment["SMART_MIX_ROOT"], !env.isEmpty {
            candidates.append(URL(fileURLWithPath: env, isDirectory: true))
        }
        if let saved = UserDefaults.standard.string(forKey: "smartmix.projectRoot") {
            candidates.append(URL(fileURLWithPath: saved, isDirectory: true))
        }
        candidates.append(realHomeDirectory().appendingPathComponent("Dev/Smart-Mix"))
        var walk = Bundle.main.bundleURL
        for _ in 0..<8 {
            candidates.append(walk)
            walk.deleteLastPathComponent()
        }
        for url in candidates {
            let marker = url.appendingPathComponent("package.json")
            if FileManager.default.fileExists(atPath: marker.path),
               FileManager.default.fileExists(atPath: url.appendingPathComponent("engine").path) {
                return url
            }
        }
        throw EngineHostError.missingProject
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
    case missingBuild
    case missingTool(String)
    case buildFailed
    case timeout

    var errorDescription: String? {
        switch self {
        case .missingProject:
            return "Smart-Mix 프로젝트 폴더를 찾지 못했습니다. 이 맥의 Dev/Smart-Mix에서 엔진을 먼저 준비하세요."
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
}
