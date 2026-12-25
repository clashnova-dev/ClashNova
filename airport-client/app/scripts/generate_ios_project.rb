# Writes ios/ClashNova.xcodeproj: the Swift host of the TSX interface and the Packet Tunnel
# extension, compiled from the vendored plugin's sources in airport-mobile (their Flutter files
# are left out).
#
#   ruby scripts/generate_ios_project.rb
#
# The NSH embed SDK is linked from .tools/nsh-embed-<version>/ios (searched upwards from here, or
# $NSH_EMBED_DIR) and libbox from airport-mobile/third_party/sing_box, both outside git.
require "fileutils"
require "json"
require "xcodeproj"

NSH_VERSION = "0.11.0"
APP_ID = "dev.airport.airportMobile.nsh"
TEAM = "2RZ6ST42DB"

app_dir = File.expand_path("..", __dir__)
ios_dir = File.join(app_dir, "ios")
plugin = File.expand_path("../../airport-mobile/third_party/sing_box/ios/sing_box", app_dir)
# One version for the interface and the package, as on Android.
app_config = JSON.parse(File.read(File.join(app_dir, "nsh.json")))

embed = ENV["NSH_EMBED_DIR"]
dir = app_dir
while embed.nil? && dir != "/"
  candidate = File.join(dir, ".tools", "nsh-embed-#{NSH_VERSION}", "ios", "nsh-embed-ios")
  embed = candidate if File.directory?(candidate)
  dir = File.dirname(dir)
end
abort "NSH embed SDK not found: set NSH_EMBED_DIR to the unpacked nsh-embed-ios" unless embed && File.directory?(embed)
libbox = File.join(plugin, "Frameworks", "Libbox.xcframework")
abort "libbox missing: run python3 scripts/prepare-libbox.py apple" unless File.directory?(libbox)
# The LAN transfer (the desktop's Rust crate behind a C interface), built outside Xcode.
lan_ffi = File.expand_path("../lan-ffi", app_dir)
lan_targets = { "iphoneos" => "aarch64-apple-ios", "iphonesimulator" => "aarch64-apple-ios-sim" }
lan_targets.each_value do |target|
  next if File.file?(File.join(lan_ffi, "target", target, "release", "libnova_lan.a"))
  abort "lan-ffi missing: run scripts/build_lan_ios.sh"
end

frameworks = File.join(ios_dir, "Frameworks")
FileUtils.mkdir_p(frameworks)
%w[NativeShell NativeShellDev].each do |name|
  link = File.join(frameworks, "#{name}.xcframework")
  FileUtils.rm_f(link)
  File.symlink(File.join(embed, "#{name}.xcframework"), link)
end

project_path = File.join(ios_dir, "ClashNova.xcodeproj")
FileUtils.rm_rf(project_path)
project = Xcodeproj::Project.new(project_path)

app = project.new_target(:application, "ClashNova", :ios, "15.0")
tunnel = project.new_target(:app_extension, "PacketTunnel", :ios, "15.0")

project.build_configurations.each do |config|
  config.build_settings.merge!(
    "DEVELOPMENT_TEAM" => TEAM,
    "CODE_SIGN_STYLE" => "Automatic",
    "SWIFT_VERSION" => "5.0",
    "MARKETING_VERSION" => app_config.fetch("version"),
    "CURRENT_PROJECT_VERSION" => app_config.fetch("build").to_s,
    "TARGETED_DEVICE_FAMILY" => "1,2",
    # The embed SDK ships the arm64 simulator only.
    "EXCLUDED_ARCHS[sdk=iphonesimulator*]" => "x86_64",
    "ENABLE_USER_SCRIPT_SANDBOXING" => "YES"
  )
end

app.build_configurations.each do |config|
  sdk = config.name == "Debug" ? "NativeShellDev" : "NativeShell"
  config.build_settings.merge!(
    "PRODUCT_BUNDLE_IDENTIFIER" => APP_ID,
    "PRODUCT_NAME" => "ClashNova",
    "INFOPLIST_FILE" => "App/Info.plist",
    "CODE_SIGN_ENTITLEMENTS" => "App/App.entitlements",
    "ASSETCATALOG_COMPILER_APPICON_NAME" => "AppIcon",
    "LD_RUNPATH_SEARCH_PATHS" => ["$(inherited)", "@executable_path/Frameworks"],
    "FRAMEWORK_SEARCH_PATHS[sdk=iphoneos*]" => ["$(inherited)", "$(SRCROOT)/Frameworks/#{sdk}.xcframework/ios-arm64"],
    "FRAMEWORK_SEARCH_PATHS[sdk=iphonesimulator*]" => ["$(inherited)", "$(SRCROOT)/Frameworks/#{sdk}.xcframework/ios-arm64-simulator"],
    "SWIFT_OBJC_BRIDGING_HEADER" => "App/ClashNova-Bridging-Header.h",
    "HEADER_SEARCH_PATHS" => ["$(inherited)", "$(SRCROOT)/../../lan-ffi/include"],
    "OTHER_LDFLAGS" => ["$(inherited)", "-framework", "NativeShell", "-lnova_lan"]
  )
  lan_targets.each do |platform, target|
    config.build_settings["LIBRARY_SEARCH_PATHS[sdk=#{platform}*]"] =
      ["$(inherited)", "$(SRCROOT)/../../lan-ffi/target/#{target}/release"]
  end
end

tunnel.build_configurations.each do |config|
  config.build_settings.merge!(
    "PRODUCT_BUNDLE_IDENTIFIER" => "#{APP_ID}.PacketTunnel",
    "PRODUCT_NAME" => "PacketTunnel",
    "INFOPLIST_FILE" => "PacketTunnel/Info.plist",
    "CODE_SIGN_ENTITLEMENTS" => "PacketTunnel/PacketTunnel.entitlements",
    "APPLICATION_EXTENSION_API_ONLY" => "YES",
    "SKIP_INSTALL" => "YES",
    "SING_BOX_APP_GROUP" => "group.#{APP_ID}",
    "LD_RUNPATH_SEARCH_PATHS" => ["$(inherited)", "@executable_path/Frameworks", "@executable_path/../../Frameworks"]
  )
end

# Files are referenced where they are; a group per folder keeps the navigator readable.
def reference(project, name, paths)
  group = project.main_group.find_subpath(name, true)
  paths.map { |path| group.files.find { |f| f.real_path.to_s == path } || group.new_reference(path) }
end

shared = Dir[File.join(plugin, "Sources", "SingBoxShared", "*.swift")].sort
provider = Dir[File.join(plugin, "Sources", "SingBoxTunnel", "*.swift")].sort
controller = %w[TunnelController CommandStreamHandler LibboxConverters LogEventBuffer PluginError].map { |n| File.join(plugin, "Sources", "sing_box", "#{n}.swift") }
(shared + provider + controller).each { |path| abort "missing #{path}" unless File.file?(path) }

shared_refs = reference(project, "SingBoxShared", shared)
app.add_file_references(reference(project, "App", Dir[File.join(ios_dir, "App", "*.swift")].sort))
app.add_file_references(shared_refs + reference(project, "SingBoxController", controller))
tunnel.add_file_references(shared_refs + reference(project, "SingBoxTunnel", provider))
tunnel.add_file_references(reference(project, "PacketTunnel", [File.join(ios_dir, "PacketTunnel", "PacketTunnelProvider.swift")]))

app_resources = reference(project, "App", [File.join(ios_dir, "App", "Assets.xcassets"), File.join(ios_dir, "App", "LaunchScreen.storyboard")])
# The built interface (`nsh build --out ios/nsh`), copied as a folder.
bundle = project.main_group.new_reference("nsh")
bundle.last_known_file_type = "folder"
app.add_resources(app_resources + [bundle])
tunnel.add_resources(reference(project, "SingBoxTunnel", [File.join(plugin, "Sources", "SingBoxTunnel", "PrivacyInfo.xcprivacy")]))

libbox_ref = reference(project, "Frameworks", [libbox]).first
[app, tunnel].each do |target|
  target.frameworks_build_phase.add_file_reference(libbox_ref)
  # libbox reads UIDevice; linking the xcframework by hand does not pull UIKit in.
  target.add_system_framework(%w[NetworkExtension UserNotifications UIKit])
  target.add_system_library_tbd("resolv")
end

app.add_dependency(tunnel)
embed_phase = app.new_copy_files_build_phase("Embed App Extensions")
embed_phase.symbol_dst_subfolder_spec = :plug_ins
embed_file = embed_phase.add_file_reference(tunnel.product_reference)
embed_file.settings = { "ATTRIBUTES" => ["RemoveHeadersOnCopy"] }

project.predictabilize_uuids
project.save

scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.set_launch_target(app)
scheme.save_as(project_path, "ClashNova", true)
puts "wrote #{project_path}"
