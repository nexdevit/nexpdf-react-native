require "json"
package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "nexpdf-react-native"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.license      = { :type => "Commercial" }
  s.authors      = "NexPDF"
  s.homepage     = "https://nexpdf.dev"
  s.platforms    = { :ios => "15.0" }
  s.source       = { :path => "." }
  s.source_files = "ios/*.{h,m,swift}"
  s.swift_version = "5.9"
  # The core (Rust + C header, from scripts/build-ios-xcframework.sh) and the reader UI come from
  # the NexPdf / NexPdfUI pods in sdks/swift. In the app's Podfile:
  #   pod 'NexPdf',   :path => '<NexPDF SDK>/sdks/swift'
  #   pod 'NexPdfUI', :path => '<NexPDF SDK>/sdks/swift'
  s.dependency "NexPdf"     # NexPdfTsaBridge.swift (NexPdf.setTsaCallback)
  s.dependency "NexPdfUI"
  s.dependency "React-Core"
end
