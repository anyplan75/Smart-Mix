// Copyright (c) 2026 anyplan. All Rights Reserved.
// Proprietary and confidential.
//
// 맥 앱은 앱 안의 현장 엔진을 켜고, 웹 화면(HTTP 8080)을 엽니다.
// 콘솔 제어와 소리 분석은 엔진이 합니다.

import Foundation

final class EngineHost {
    static let fieldURL = URL(string: "http://127.0.0.1:8080/")!
    private var process: Process?
    private(set) var startedByApp = false

    func ensureRunning(completion: @escaping (Result<Void, Error>) -> Void) {
        probe(url: Self.fieldURL) { [weak self] alive in
            guard let self else { return }
            if alive {
                completion(.failure(EngineHostError.portBusy))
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

    func stopIfStartedByApp() {
        guard startedByApp, let process else { return }
        if process.isRunning {
            process.terminate()
            let deadline = Date().addingTimeInterval(5)
            while process.isRunning && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.05)
            }
            if process.isRunning {
                process.interrupt()
                kill(process.processIdentifier, SIGKILL)
            }
        }
        self.process = nil
        startedByApp = false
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
            if let process = self?.process, !process.isRunning {
                completion(.failure(EngineHostError.engineExited))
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
        guard let resources = Bundle.main.resourceURL else {
            throw EngineHostError.missingBundle
        }
        let engineRoot = resources.appendingPathComponent("engine", isDirectory: true)
        let watchdog = engineRoot.appendingPathComponent("dist/watchdog.js")
        let uiDist = resources.appendingPathComponent("ui/dist", isDirectory: true)
        let node = try bundledNode()
        guard FileManager.default.isReadableFile(atPath: watchdog.path),
              FileManager.default.isReadableFile(atPath: uiDist.appendingPathComponent("index.html").path),
              FileManager.default.isExecutableFile(atPath: node.path) else {
            throw EngineHostError.missingBundle
        }

        let data = try dataDirectory()
        let process = Process()
        process.executableURL = node
        process.arguments = [watchdog.path]
        process.currentDirectoryURL = engineRoot
        var env = ProcessInfo.processInfo.environment
        env["SMART_MIX_DATA"] = data.path
        env["SMART_MIX_UI_DIST"] = uiDist.path
        env["CONSOLE_HUB_NO_OPEN"] = "1"
        process.environment = env
        let log = data.appendingPathComponent("logs/app-engine.log")
        try FileManager.default.createDirectory(at: log.deletingLastPathComponent(), withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: log.path) {
            FileManager.default.createFile(atPath: log.path, contents: nil)
        }
        let handle = try FileHandle(forWritingTo: log)
        try handle.seekToEnd()
        process.standardOutput = handle
        process.standardError = handle
        try process.run()
        self.process = process
        startedByApp = true
    }

    private func bundledNode() throws -> URL {
        let node = Bundle.main.bundleURL
            .appendingPathComponent("Contents/Helpers/SmartMixEngine.app/Contents/MacOS/SmartMixEngine")
        if FileManager.default.isExecutableFile(atPath: node.path) {
            return node
        }
        throw EngineHostError.missingBundle
    }

    private func dataDirectory() throws -> URL {
        let base = try FileManager.default.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
        let data = base.appendingPathComponent("SmartMix", isDirectory: true)
        try FileManager.default.createDirectory(at: data, withIntermediateDirectories: true)
        return data
    }
}

enum EngineHostError: LocalizedError {
    case missingBundle
    case portBusy
    case engineExited
    case timeout

    var errorDescription: String? {
        switch self {
        case .missingBundle:
            return "앱 안의 현장 엔진을 찾지 못했습니다. Smart Mix를 다시 설치해 주세요."
        case .portBusy:
            return "현장 화면 포트가 이미 사용 중입니다. 다른 Smart Mix나 현장 엔진을 끈 뒤 다시 열어 주세요."
        case .engineExited:
            return "앱 안의 현장 엔진이 바로 꺼졌습니다."
        case .timeout:
            return "현장 엔진이 제시간에 켜지지 않았습니다."
        }
    }
}
