// Stellt das Motiv eines Bildes frei (Apple Vision, läuft lokal und kostenlos) und speichert es als PNG mit Transparenz.
// Aufruf: cutout eingabe.jpg ausgabe.png
// Übersetzen: swiftc -O tools/cutout.swift -o tools/cutout   (macht der Server beim ersten Gebrauch selbst)
import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

let args = CommandLine.arguments
guard args.count == 3 else {
    FileHandle.standardError.write("Aufruf: cutout eingabe ausgabe.png\n".data(using: .utf8)!)
    exit(2)
}
let input = URL(fileURLWithPath: args[1]), output = URL(fileURLWithPath: args[2])

func fail(_ msg: String) -> Never {
    FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
    exit(1)
}

guard let src = CGImageSourceCreateWithURL(input as CFURL, nil),
      let image = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fail("Bild nicht lesbar") }

let request = VNGenerateForegroundInstanceMaskRequest()
let handler = VNImageRequestHandler(cgImage: image)
do { try handler.perform([request]) } catch { fail("Vision: \(error)") }
guard let result = request.results?.first, !result.allInstances.isEmpty else { fail("kein Motiv gefunden") }

// Alle gefundenen Motive behalten, in Originalgröße (nicht zugeschnitten)
let buffer: CVPixelBuffer
do {
    buffer = try result.generateMaskedImage(ofInstances: result.allInstances, from: handler, croppedToInstancesExtent: false)
} catch { fail("Maske: \(error)") }

let ci = CIImage(cvPixelBuffer: buffer)
let context = CIContext()
guard let cg = context.createCGImage(ci, from: ci.extent),
      let dest = CGImageDestinationCreateWithURL(output as CFURL, UTType.png.identifier as CFString, 1, nil) else { fail("PNG nicht erzeugbar") }
CGImageDestinationAddImage(dest, cg, nil)
guard CGImageDestinationFinalize(dest) else { fail("PNG nicht schreibbar") }
