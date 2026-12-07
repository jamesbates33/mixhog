cmake_minimum_required(VERSION 3.22)
project(MixHogPlugin VERSION 1.1.0)

# JUCE: uses plugin/.deps/JUCE if present (fast local builds), otherwise downloads it.
set(JUCE_TAG 9.0.6)
if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/.deps/JUCE/CMakeLists.txt")
    add_subdirectory(.deps/JUCE)
else()
    include(FetchContent)
    FetchContent_Declare(JUCE GIT_REPOSITORY https://github.com/juce-framework/JUCE.git GIT_TAG ${JUCE_TAG} GIT_SHALLOW TRUE)
    FetchContent_MakeAvailable(JUCE)
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Windows builds VST3 + standalone; the Arch package builds both too (VST3 into /usr/lib/vst3)
set(JAMBI_FORMATS "VST3;Standalone" CACHE STRING "Plugin formats to build")
set(FORMATS ${JAMBI_FORMATS})

# The two codes make the VST3's ID. They stay from the Jambi Mix Bus days, so DAW sessions that
# used it load MixHog in its place. Never change them.
juce_add_plugin(MixHog
    COMPANY_NAME "MixHog"
    COMPANY_WEBSITE "https://mixhog.app"
    BUNDLE_ID app.mixhog.plugin
    PLUGIN_MANUFACTURER_CODE Jmbi
    PLUGIN_CODE JmMx
    PRODUCT_NAME "MixHog"
    ICON_BIG "${CMAKE_CURRENT_SOURCE_DIR}/../prod-files/assets/img/brand/mixhog-icon-512.png"
    DESCRIPTION "Live tonal balance, loudness, reference A/B and full mix report"
    FORMATS ${FORMATS}
    IS_SYNTH FALSE
    NEEDS_MIDI_INPUT FALSE
    NEEDS_MIDI_OUTPUT FALSE
    IS_MIDI_EFFECT FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE
    VST3_CATEGORIES Fx Analyzer
    NEEDS_WEB_BROWSER TRUE
    NEEDS_WEBVIEW2 TRUE
    NEEDS_CURL TRUE
    COPY_PLUGIN_AFTER_BUILD FALSE)

# The plugin UI is the site's own analysis code (bands.js, report.js, live.js, the worker and
# the stylesheet) plus the plugin page, so the numbers and charts match the website exactly.
set(JAMBI_SITE_ASSETS "${CMAKE_CURRENT_SOURCE_DIR}/../prod-files/assets" CACHE PATH "The site's assets folder")
set(SITE ${JAMBI_SITE_ASSETS})
juce_add_binary_data(JambiUI SOURCES
    ui/index.html
    ui/plugin.js
    ui/overlap.js
    ui/plugin.css
    ${SITE}/css/app.css
    ${SITE}/js/bands.js
    ${SITE}/js/report.js
    ${SITE}/js/live.js
    ${SITE}/js/analysis-worker.js)

target_sources(MixHog PRIVATE
    src/PluginProcessor.cpp
    src/PluginEditor.cpp
    src/Reference.cpp
    src/Link.cpp
    src/Loopback.cpp)

target_compile_definitions(MixHog PUBLIC
    JUCE_WEB_BROWSER=1
    JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING=1
    JUCE_USE_CURL=1
    JUCE_USE_MP3AUDIOFORMAT=1
    JUCE_USE_FLAC=1
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0
    JUCE_REPORT_APP_USAGE=0
    JAMBI_VERSION="${PROJECT_VERSION}")

target_link_libraries(MixHog
    PRIVATE
        JambiUI
        juce::juce_audio_utils
        juce::juce_audio_formats
        juce::juce_dsp
        juce::juce_gui_extra
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_warning_flags)
# Monitoring an output (standalone) on Linux goes through PulseAudio / pipewire-pulse
if(UNIX AND NOT APPLE)
    find_package(PkgConfig REQUIRED)
    pkg_check_modules(PULSE REQUIRED IMPORTED_TARGET libpulse libpulse-simple)
    target_link_libraries(MixHog PRIVATE PkgConfig::PULSE)
endif()

# No LTO: whole-program optimisation redoes all code generation at link time, which would make
# the cached build pointless (and gains next to nothing for a meter plugin).

# Headless processor test (not shipped): cmake -DJAMBI_TESTS=ON, then JambiTest mix.wav ref.wav
option(JAMBI_TESTS "Build the headless test" OFF)
if(JAMBI_TESTS)
    add_executable(JambiTest test/main.cpp)
    target_link_libraries(JambiTest PRIVATE MixHog)
    # same headers and module settings as the plugin, without compiling the modules twice
    target_include_directories(JambiTest PRIVATE $<TARGET_PROPERTY:MixHog,INCLUDE_DIRECTORIES>)
    target_compile_definitions(JambiTest PRIVATE $<TARGET_PROPERTY:MixHog,COMPILE_DEFINITIONS>)
endif()
