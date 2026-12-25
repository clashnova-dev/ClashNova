// Writes airport-client/app/mobile/icons from the fonts the Flutter app draws its icons with, so both apps show the
// same glyphs. Run from airport-mobile after `flutter pub get`:
//
//   swift ../airport-client/app/scripts/export_icons.swift
//
// Every `LucideIcons.x` in lib/ becomes mobile/icons/x.svg; the two back arrows come from Material
// Icons, as BackButton draws them. progress.svg is drawn by hand and left alone.
import CoreText
import Foundation

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let out = root.appendingPathComponent("../airport-client/app/mobile/icons")
let packageConfig = root.appendingPathComponent(".dart_tool/package_config.json")
let config = try JSONSerialization.jsonObject(with: Data(contentsOf: packageConfig)) as! [String: Any]
let packages = config["packages"] as! [[String: Any]]
let lucide = URL(string: packages.first { $0["name"] as? String == "lucide_icons_flutter" }!["rootUri"] as! String)!
let flutter = URL(string: config["flutterRoot"] as! String)!

func matches(_ pattern: String, in text: String) -> [[String]] {
    let regex = try! NSRegularExpression(pattern: pattern)
    return regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).map { match in
        (1..<match.numberOfRanges).map { String(text[Range(match.range(at: $0), in: text)!]) }
    }
}

/// A glyph as a 24x24 SVG, placed as Flutter's Icon widget draws it: centered across its advance,
/// the leading split evenly above and below.
func export(_ name: String, _ code: Int, from face: CTFont, credit: String) throws {
    let ascent = CTFontGetAscent(face), descent = CTFontGetDescent(face)
    let top = ascent + (24 - ascent - descent) / 2
    var character = [UniChar(code)]
    var glyph = [CGGlyph(0)]
    guard CTFontGetGlyphsForCharacters(face, &character, &glyph, 1),
          let path = CTFontCreatePathForGlyph(face, glyph[0], nil) else { fatalError("no glyph for \(name)") }
    let shift = (24 - CTFontGetAdvancesForGlyphs(face, .horizontal, glyph, nil, 1)) / 2
    var d = ""
    func point(_ q: CGPoint) -> String { String(format: "%.2f %.2f", q.x + shift, top - q.y) }
    path.applyWithBlock { element in
        let points = element.pointee.points
        switch element.pointee.type {
        case .moveToPoint: d += "M\(point(points[0]))"
        case .addLineToPoint: d += "L\(point(points[0]))"
        case .addQuadCurveToPoint: d += "Q\(point(points[0])) \(point(points[1]))"
        case .addCurveToPoint: d += "C\(point(points[0])) \(point(points[1])) \(point(points[2]))"
        case .closeSubpath: d += "Z"
        @unknown default: break
        }
    }
    let svg = """
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="#000">
      <!-- \(credit) -->
      <path d="\(d)"/>
    </svg>

    """
    try svg.write(to: out.appendingPathComponent("\(name).svg"), atomically: true, encoding: .utf8)
}

func font(at url: URL) -> CTFont {
    CTFontCreateWithGraphicsFont(CGFont(CGDataProvider(url: url as CFURL)!)!, 24, nil, nil)
}

var used = Set<String>()
let sources = FileManager.default.enumerator(at: root.appendingPathComponent("lib"), includingPropertiesForKeys: nil)!
for case let file as URL in sources where file.pathExtension == "dart" {
    for match in matches(#"LucideIcons\.(\w+)"#, in: try String(contentsOf: file, encoding: .utf8)) { used.insert(match[0]) }
}
let declarations = try String(contentsOf: lucide.appendingPathComponent("lib/lucide_icons.dart"), encoding: .utf8)
var codes: [String: Int] = [:]
for match in matches(#"static const IconData (\w+) = const IconData\((\d+),\s*fontFamily: 'Lucide',"#, in: declarations) {
    codes[match[0]] = Int(match[1])!
}

// share2 -> share-2, qrCode -> qr-code, as the SVG files are named.
func kebab(_ name: String) -> String {
    name.replacingOccurrences(of: "(?<=[a-z0-9])(?=[A-Z])|(?<=[a-zA-Z])(?=[0-9])", with: "-", options: .regularExpression)
        .lowercased()
}

let lucideFont = font(at: lucide.appendingPathComponent("assets/lucide.ttf"))
for name in used.sorted() {
    try export(kebab(name), codes[name]!, from: lucideFont, credit: "Lucide (ISC)")
}
let material = font(at: flutter.appendingPathComponent("bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf"))
try export("back-ios", 0xf570, from: material, credit: "Material Icons (Apache-2.0)")
try export("back-android", 0xe092, from: material, credit: "Material Icons (Apache-2.0)")
print("\(used.count) Lucide icons and 2 back arrows written to airport-client/app/mobile/icons")
