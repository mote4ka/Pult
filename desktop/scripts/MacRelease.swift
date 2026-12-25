// Accept public metadata only. Never evaluate release notes or follow asset URLs.
import Foundation

struct Release: Decodable {
    struct Asset: Decodable {
        let name: String
        let digest: String?
        let state: String
    }
    let tag_name: String
    let draft: Bool
    let assets: [Asset]

    // Both old Mac-only and current cross-platform tags share one version order.
    var order: [Int]? {
        let format = #"^(mac-|v)[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}(-beta\.[0-9]{1,12})?\z"#
        guard !draft, assets.contains(where: { $0.name == "Pult-macOS.zip" }),
              tag_name.range(of: format, options: .regularExpression) != nil else { return nil }
        var numbers = tag_name.split(whereSeparator: { !$0.isNumber }).compactMap { Int($0) }
        if numbers.count == 3 { numbers.append(Int.max) }
        return numbers
    }
}

func fail(_ reason: String) -> Never {
    FileHandle.standardError.write(Data(("error: Pult. " + reason + "\n").utf8))
    exit(1)
}

let data = FileHandle.standardInput.readDataToEndOfFile()
guard let releases = try? JSONDecoder().decode([Release].self, from: data) else {
    fail("Не удалось прочитать список выпусков GitHub.")
}
let candidates = releases.compactMap { release in
    release.order.map { (order: $0, release: release) }
}
guard let latest = candidates.max(by: {
    $0.order.lexicographicallyPrecedes($1.order)
})?.release else {
    fail("Не найден выпуск для Mac с Apple Silicon.")
}
let archives = latest.assets.filter { $0.name == "Pult-macOS.zip" }
guard archives.count == 1, archives[0].state == "uploaded",
      let digest = archives[0].digest,
      digest.range(of: #"^sha256:[0-9a-f]{64}\z"#, options: .regularExpression) != nil else {
    fail("В последнем выпуске нет готового ZIP с SHA-256. Повторите проверку позже.")
}
print(latest.tag_name, digest.dropFirst(7))
