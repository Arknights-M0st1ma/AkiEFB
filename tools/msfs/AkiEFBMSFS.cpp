#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <SimConnect.h>
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>

namespace {
enum : DWORD { Aircraft = 1, Sample, SimRunning, PauseState, PositionChanged, Probe };
enum Field {
    SimTime, ZuluTime, Latitude, Longitude, Heading, GroundSpeed, TrueAirspeed,
    ParkingBrake, Fuel, Mass, Elevation, Agl, IndicatedAirspeed, VerticalSpeed,
    OnGround, GearHandle, Slew, CameraState, EngineCount, EngineType, Engine1, Engine2, Engine3, Engine4,
    VerticalVelocity, NormalG, Pitch, YokePitch, SurfaceVelocity, TouchdownLat, TouchdownLon,
    Compression1, Compression2, Compression3, Running1, Running2, Running3, Running4, LightStates,
    AmbientTemp, TotalAirTemp, AmbientInCloud, AmbientPrecipState, AmbientVisibility, SurfaceCondition,
    FieldCount
};
struct Datum { const char* name; const char* unit; const char* output; };
constexpr Datum fields[] = {
    {"ABSOLUTE TIME", "seconds", "simTimeSec"},
    {"ZULU TIME", "seconds", "zuluTimeSec"},
    {"PLANE LATITUDE", "degrees", "latitude"},
    {"PLANE LONGITUDE", "degrees", "longitude"},
    {"PLANE HEADING DEGREES TRUE", "degrees", "trueHeadingDeg"},
    {"GROUND VELOCITY", "meters/second", "groundSpeedMps"},
    {"AIRSPEED TRUE", "knots", "trueAirspeedKt"},
    {"BRAKE PARKING POSITION", "bool", nullptr},
    {"FUEL TOTAL QUANTITY WEIGHT EX1", "kilograms", "fuelKg"},
    {"TOTAL WEIGHT", "kilograms", "totalMassKg"},
    {"PLANE ALTITUDE", "meters", "elevationM"},
    {"PLANE ALT ABOVE GROUND", "meters", "aglM"},
    {"AIRSPEED INDICATED", "knots", "indicatedAirspeedKt"},
    {"VERTICAL SPEED", "feet/minute", "verticalSpeedFpm"},
    {"SIM ON GROUND", "bool", nullptr},
    {"GEAR HANDLE POSITION", "bool", nullptr},
    {"IS SLEW ACTIVE", "bool", nullptr},
    {"CAMERA STATE", "enum", nullptr},
    {"NUMBER OF ENGINES", "number", nullptr},
    {"ENGINE TYPE", "enum", nullptr},
    {"TURB ENG N1:1", "percent", nullptr},
    {"TURB ENG N1:2", "percent", nullptr},
    {"TURB ENG N1:3", "percent", nullptr},
    {"TURB ENG N1:4", "percent", nullptr},
    {"VELOCITY WORLD Y", "meters/second", "verticalVelocityMps"},
    {"G FORCE", "GForce", "normalG"},
    {"PLANE PITCH DEGREES", "degrees", "pitchDeg"},
    {"YOKE Y POSITION", "percent over 100", "pitchInput"},
    {"PLANE TOUCHDOWN NORMAL VELOCITY", "feet/second", "surfaceVelocityFps"},
    {"PLANE TOUCHDOWN LATITUDE", "degrees", "touchdownLatitude"},
    {"PLANE TOUCHDOWN LONGITUDE", "degrees", "touchdownLongitude"},
    {"CONTACT POINT COMPRESSION:0", "position", nullptr},
    {"CONTACT POINT COMPRESSION:1", "position", nullptr},
    {"CONTACT POINT COMPRESSION:2", "position", nullptr},
    {"GENERAL ENG COMBUSTION:1", "bool", nullptr},
    {"GENERAL ENG COMBUSTION:2", "bool", nullptr},
    {"GENERAL ENG COMBUSTION:3", "bool", nullptr},
    {"GENERAL ENG COMBUSTION:4", "bool", nullptr},
    {"LIGHT ON STATES", "mask", nullptr},
    {"AMBIENT TEMPERATURE", "celsius", "oatC"},
    {"TOTAL AIR TEMPERATURE", "celsius", "tatC"},
    {"AMBIENT IN CLOUD", "bool", nullptr},
    {"AMBIENT PRECIP STATE", "mask", "precipState"},
    {"AMBIENT VISIBILITY", "meters", "visibilityM"},
    {"SURFACE CONDITION", "enum", "surfaceCondition"},
};
static_assert(sizeof(fields) / sizeof(*fields) == FieldCount, "SimConnect definition and payload must agree");
constexpr DWORD BeaconLightBit = 0x0002;
constexpr DWORD LandingLightBit = 0x0004;

void waiting() {
    std::puts("{\"status\":\"waiting\"}");
    std::fflush(stdout);
}

struct State {
    bool running = false;
    bool pauseKnown = false;
    bool paused = false;
    bool loading = false;
    bool relocating = false;
    bool replay = false;
    bool hasSample = false;
    bool frameSampling = false;
    double frameSamplingUntil = 0;
    double sample[FieldCount] = {};
    ULONGLONG lastOutput = 0;

    void gap() {
        hasSample = false;
        frameSamplingUntil = 0;
        waiting();
        lastOutput = GetTickCount64();
    }

    bool needsFrames() {
        if (!running || !pauseKnown || paused || loading || relocating || replay || !hasSample ||
            sample[Slew] != 0 || sample[CameraState] == 15) return false;
        if (!sample[OnGround] && std::isfinite(sample[Agl]) && sample[Agl] < 450)
            frameSamplingUntil = sample[SimTime] + 5;
        return sample[SimTime] <= frameSamplingUntil;
    }

    void output() {
        if (!running || !pauseKnown || loading || relocating || !hasSample) { gap(); return; }
        const bool unusable = replay || sample[Slew] != 0 || sample[CameraState] == 15;
        std::printf("{\"paused\":%s,\"replay\":%s,\"onGround\":%s,\"gearHandle\":%d,\"parkingBrake\":%d",
            paused ? "true" : "false", unusable ? "true" : "false",
            sample[OnGround] != 0 ? "true" : "false", sample[GearHandle] != 0 ? 1 : 0, sample[ParkingBrake] != 0 ? 1 : 0);
        const double lightStates = sample[LightStates];
        if (lightStates >= 0 && lightStates <= MAXDWORD) {
            const DWORD mask = static_cast<DWORD>(lightStates);
            std::printf(",\"landingLightsOn\":%s,\"beaconLightsOn\":%s",
                (mask & LandingLightBit) ? "true" : "false",
                (mask & BeaconLightBit) ? "true" : "false");
        }
        if (std::isfinite(sample[AmbientInCloud])) {
            std::printf(",\"inCloud\":%s", sample[AmbientInCloud] != 0 ? "true" : "false");
        }
        for (size_t i = 0; i < FieldCount; ++i) {
            if (fields[i].output && std::isfinite(sample[i]))
                std::printf(",\"%s\":%.17g", fields[i].output, i == Pitch ? -sample[i] : sample[i]);
        }
        if (std::all_of(sample + Compression1, sample + Compression3 + 1, [](double value) { return std::isfinite(value); }))
            std::printf(",\"gearCompression\":[%.9g,%.9g,%.9g]", sample[Compression1], sample[Compression2], sample[Compression3]);
        if (sample[EngineCount] >= 1 && sample[EngineCount] <= 4) {
            const int count = static_cast<int>(sample[EngineCount]);
            if (std::all_of(sample + Running1, sample + Running1 + count, [](double value) { return value == 0 || value == 1; })) {
                std::printf(",\"engineRunning\":[%d", sample[Running1] != 0 ? 1 : 0);
                for (int i = 1; i < count; ++i) std::printf(",%d", sample[Running1 + i] != 0 ? 1 : 0);
                std::putchar(']');
            }
        }
        if ((sample[EngineType] == 1 || sample[EngineType] == 5) && sample[EngineCount] >= 1 && sample[EngineCount] <= 4) {
            const int count = static_cast<int>(sample[EngineCount]);
            if (std::all_of(sample + Engine1, sample + Engine1 + count, [](double n1) { return std::isfinite(n1); })) {
                std::printf(",\"engineN1\":[%.17g", sample[Engine1]);
                for (int i = 1; i < count; ++i) std::printf(",%.17g", sample[Engine1 + i]);
                std::putchar(']');
            }
        }
        std::puts("}");
        std::fflush(stdout);
        lastOutput = GetTickCount64();
    }

    void flow(SIMCONNECT_FLOW_EVENT event) {
        switch (event) {
        case SIMCONNECT_FLOW_EVENT_FLT_LOAD: loading = true; gap(); break;
        case SIMCONNECT_FLOW_EVENT_FLT_LOADED: loading = false; relocating = false; replay = false; break;
        case SIMCONNECT_FLOW_EVENT_TELEPORT_START:
        case SIMCONNECT_FLOW_EVENT_BACK_ON_TRACK_START:
        case SIMCONNECT_FLOW_EVENT_SKIP_START: relocating = true; gap(); break;
        case SIMCONNECT_FLOW_EVENT_TELEPORT_DONE:
        case SIMCONNECT_FLOW_EVENT_BACK_ON_TRACK_DONE:
        case SIMCONNECT_FLOW_EVENT_SKIP_DONE: relocating = false; break;
        case SIMCONNECT_FLOW_EVENT_REPLAY_START: replay = true; gap(); break;
        case SIMCONNECT_FLOW_EVENT_REPLAY_END: replay = false; gap(); break;
        case SIMCONNECT_FLOW_EVENT_BACK_TO_MAIN_MENU:
        case SIMCONNECT_FLOW_EVENT_FLIGHT_END: running = false; gap(); break;
        default: break;
        }
    }
};

DWORD WINAPI watchOwner(LPVOID stopped) {
    // Node keeps its end of stdin open for the lifetime of the service.
    char unused;
    DWORD read;
    ReadFile(GetStdHandle(STD_INPUT_HANDLE), &unused, 1, &read, nullptr);
    SetEvent(static_cast<HANDLE>(stopped));
    return 0;
}

int collect(HANDLE sim, HANDLE* signals) {
    for (const auto& field : fields) {
        if (FAILED(SimConnect_AddToDataDefinition(sim, Aircraft, field.name, field.unit))) {
            std::fprintf(stderr, "SimConnect rejected %s\n", field.name);
            return 1;
        }
    }
    if (FAILED(SimConnect_SubscribeToSystemEvent(sim, SimRunning, "Sim")) ||
        FAILED(SimConnect_SubscribeToSystemEvent(sim, PauseState, "Pause_EX1")) ||
        FAILED(SimConnect_SubscribeToSystemEvent(sim, PositionChanged, "PositionChanged")) ||
        FAILED(SimConnect_SubscribeToFlowEvent(sim)) ||
        FAILED(SimConnect_RequestDataOnSimObject(sim, Sample, Aircraft, SIMCONNECT_OBJECT_ID_USER, SIMCONNECT_PERIOD_SECOND))) {
        std::fputs("SimConnect subscription failed\n", stderr);
        return 1;
    }

    State state;
    state.gap();
    ULONGLONG probeSentAt = 0;
    while (true) {
        const DWORD signaled = WaitForMultipleObjects(2, signals, FALSE, 1000);
        if (signaled == WAIT_OBJECT_0) return 0;
        if (signaled == WAIT_FAILED) return 1;
        if (signaled == WAIT_OBJECT_0 + 1) {
            SIMCONNECT_RECV* message = nullptr;
            DWORD size = 0;
            while (SUCCEEDED(SimConnect_GetNextDispatch(sim, &message, &size)) && message && message->dwID != SIMCONNECT_RECV_ID_NULL) {
                switch (message->dwID) {
                case SIMCONNECT_RECV_ID_QUIT: return 2;
                case SIMCONNECT_RECV_ID_EXCEPTION: {
                    const auto& error = *static_cast<SIMCONNECT_RECV_EXCEPTION*>(message);
                    std::fprintf(stderr, "SimConnect exception %lu (packet %lu, index %lu)\n", error.dwException, error.dwSendID, error.dwIndex);
                    return 1;
                }
                case SIMCONNECT_RECV_ID_EVENT: {
                    const auto& event = *static_cast<SIMCONNECT_RECV_EVENT*>(message);
                    if (event.uEventID == SimRunning) {
                        state.running = event.dwData != 0;
                        if (!state.running) state.gap();
                    } else if (event.uEventID == PauseState) {
                        state.pauseKnown = true;
                        state.paused = event.dwData != 0;
                        if (state.paused && state.hasSample) state.output();
                    } else if (event.uEventID == PositionChanged) state.gap();
                    break;
                }
                case SIMCONNECT_RECV_ID_FLOW_EVENT:
                    state.flow(static_cast<SIMCONNECT_RECV_FLOW_EVENT*>(message)->FlowEvent);
                    break;
                case SIMCONNECT_RECV_ID_SYSTEM_STATE: {
                    const auto& reply = *static_cast<SIMCONNECT_RECV_SYSTEM_STATE*>(message);
                    if (reply.dwRequestID == Probe && probeSentAt) {
                        probeSentAt = 0;
                        if (state.paused && state.hasSample) {
                            if (reply.dwInteger) state.output();
                            else state.gap();
                        }
                    }
                    break;
                }
                case SIMCONNECT_RECV_ID_SIMOBJECT_DATA: {
                    const auto& data = *static_cast<SIMCONNECT_RECV_SIMOBJECT_DATA*>(message);
                    const auto* bytes = reinterpret_cast<const unsigned char*>(&data.dwData);
                    const auto offset = bytes - reinterpret_cast<const unsigned char*>(message);
                    if (data.dwRequestID != Sample || data.dwDefineCount != FieldCount || size < offset + sizeof(state.sample)) break;
                    probeSentAt = 0;
                    std::memcpy(state.sample, bytes, sizeof(state.sample));
                    state.hasSample = state.sample[Mass] > 0 && state.sample[SimTime] > 0 &&
                        std::isfinite(state.sample[OnGround]) && std::isfinite(state.sample[Slew]) &&
                        std::isfinite(state.sample[CameraState]) && std::isfinite(state.sample[ParkingBrake]);
                    const bool frameSampling = state.needsFrames();
                    if (frameSampling != state.frameSampling && SUCCEEDED(SimConnect_RequestDataOnSimObject(
                        sim, Sample, Aircraft, SIMCONNECT_OBJECT_ID_USER,
                        frameSampling ? SIMCONNECT_PERIOD_SIM_FRAME : SIMCONNECT_PERIOD_SECOND)))
                        state.frameSampling = frameSampling;
                    state.output();
                    break;
                }
                default: break;
                }
            }
        }
        const auto now = GetTickCount64();
        if (probeSentAt && now - probeSentAt >= 3500) return 2;
        if (now - state.lastOutput >= 2500) {
            if (!probeSentAt) {
                if (FAILED(SimConnect_RequestSystemState(sim, Probe, "Sim"))) return 2;
                probeSentAt = now;
            }
            if (!state.paused || !state.hasSample) state.gap();
        }
    }
}
} // namespace

int main() {
    HANDLE signals[] = {CreateEventW(nullptr, TRUE, FALSE, nullptr), CreateEventW(nullptr, FALSE, FALSE, nullptr)};
    if (!signals[0] || !signals[1]) return 1;
    HANDLE owner = CreateThread(nullptr, 0, watchOwner, signals[0], 0, nullptr);
    if (!owner) return 1;
    CloseHandle(owner);
    HANDLE sim = nullptr;
    if (FAILED(SimConnect_Open(&sim, "AkiEFB", nullptr, 0, signals[1], SIMCONNECT_OPEN_CONFIGINDEX_LOCAL))) return 2;
    const int result = collect(sim, signals);
    SimConnect_Close(sim);
    return result;
}
