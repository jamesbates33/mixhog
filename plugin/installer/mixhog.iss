; MixHog installer (Inno Setup 6). Built by .github/workflows/plugin.yml.
#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif
#ifndef BuildDir
  #define BuildDir "..\build\MixHog_artefacts\Release"
#endif

[Setup]
AppId={{6F0B2E7C-4C1E-4E35-9D7B-4A61B2A3C9E1}
AppName=MixHog
AppVersion={#AppVersion}
AppPublisher=MixHog
AppPublisherURL=https://mixhog.app
DefaultDirName={autopf}\MixHog
; the AppId above is from the Jambi Mix Bus days: keeping it makes this an upgrade of that install
UsePreviousAppDir=no
DisableProgramGroupPage=yes
DisableDirPage=yes
OutputDir=Output
OutputBaseFilename=MixHog-{#AppVersion}-win64-setup
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=MixHog
SetupIconFile=mixhog.ico
UninstallDisplayIcon={app}\MixHog.exe
; remembers the setup type and the ticked components from last time (upgrades keep the same choice)
UsePreviousSetupType=yes

[Types]
Name: "full"; Description: "VST3 plug-in and standalone app"
Name: "custom"; Description: "Choose what to install"; Flags: iscustom

; AAX (Pro Tools) is planned: it needs Avid's SDK and PACE signing first (see PLAN.md)
[Components]
Name: "vst3"; Description: "VST3 plug-in (Studio One, Reaper, Cubase, Ableton Live, ...)"; Types: full custom
Name: "standalone"; Description: "Standalone app (analyse any audio input, no DAW needed)"; Types: full custom

[Files]
; VST3 bundle into the standard shared VST3 folder, where Studio One looks by default
Source: "{#BuildDir}\VST3\MixHog.vst3\*"; DestDir: "{commoncf64}\VST3\MixHog.vst3"; Components: vst3; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#BuildDir}\Standalone\MixHog.exe"; DestDir: "{app}"; Components: standalone; Flags: ignoreversion

; unticked on a reinstall: remove what an earlier install put there
[InstallDelete]
Type: filesandordirs; Name: "{commoncf64}\VST3\MixHog.vst3"; Components: not vst3
Type: files; Name: "{app}\MixHog.exe"; Components: not standalone
; the old Jambi Mix Bus install (same plug-in ID: two copies would clash in the DAW)
Type: filesandordirs; Name: "{commoncf64}\VST3\Jambi Mix Bus.vst3"
Type: filesandordirs; Name: "{autopf}\Jambi Mix Bus"
Type: files; Name: "{autoprograms}\Jambi Mix Bus.lnk"

[Icons]
Name: "{autoprograms}\MixHog"; Filename: "{app}\MixHog.exe"; Components: standalone

[Messages]
FinishedLabel=MixHog is installed. In your DAW, rescan plug-ins if it does not appear, then put it last on your main bus (after any limiter). Link it to your account with the code from Settings > Mix bus plugin: one code works for the plug-in and the standalone.
