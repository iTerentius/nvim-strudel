// Ableton Link for the nvim-strudel server: a thin Node-API wrapper.
// Times are seconds on Link's own clock (see now()); beats are app timeline
// beats; quantum is the beats per bar used for phase alignment.
#include <ableton/Link.hpp>
#include <node_api.h>

#include <chrono>
#include <memory>

namespace {

std::unique_ptr<ableton::Link> gLink;

ableton::Link& link() {
  if (!gLink) gLink = std::make_unique<ableton::Link>(120.0);
  return *gLink;
}

std::chrono::microseconds toMicros(double s) {
  return std::chrono::microseconds(static_cast<long long>(s * 1e6));
}

double fromMicros(std::chrono::microseconds m) { return m.count() / 1e6; }

double arg(napi_env env, napi_value* args, size_t argc, size_t i, double dflt) {
  double v = dflt;
  if (i < argc) napi_get_value_double(env, args[i], &v);
  return v;
}

bool argBool(napi_env env, napi_value* args, size_t argc, size_t i) {
  bool v = false;
  if (i < argc) napi_get_value_bool(env, args[i], &v);
  return v;
}

napi_value num(napi_env env, double v) {
  napi_value r;
  napi_create_double(env, v, &r);
  return r;
}

napi_value boolean(napi_env env, bool v) {
  napi_value r;
  napi_get_boolean(env, v, &r);
  return r;
}

#define ARGS(n)                \
  size_t argc = n;             \
  napi_value args[n];          \
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr)

napi_value Enable(napi_env env, napi_callback_info info) {
  ARGS(1);
  link().enable(argBool(env, args, argc, 0));
  return nullptr;
}

napi_value IsEnabled(napi_env env, napi_callback_info) {
  return boolean(env, gLink && gLink->isEnabled());
}

napi_value EnableStartStopSync(napi_env env, napi_callback_info info) {
  ARGS(1);
  link().enableStartStopSync(argBool(env, args, argc, 0));
  return nullptr;
}

napi_value Now(napi_env env, napi_callback_info) {
  return num(env, fromMicros(link().clock().micros()));
}

napi_value Peers(napi_env env, napi_callback_info) {
  return num(env, static_cast<double>(link().numPeers()));
}

napi_value Tempo(napi_env env, napi_callback_info) {
  return num(env, link().captureAppSessionState().tempo());
}

// setTempo(bpm[, atTime])
napi_value SetTempo(napi_env env, napi_callback_info info) {
  ARGS(2);
  auto& l = link();
  auto state = l.captureAppSessionState();
  const double at = arg(env, args, argc, 1, fromMicros(l.clock().micros()));
  state.setTempo(arg(env, args, argc, 0, 120.0), toMicros(at));
  l.commitAppSessionState(state);
  return nullptr;
}

// beatAtTime(time, quantum)
napi_value BeatAtTime(napi_env env, napi_callback_info info) {
  ARGS(2);
  auto state = link().captureAppSessionState();
  return num(env, state.beatAtTime(toMicros(arg(env, args, argc, 0, 0)), arg(env, args, argc, 1, 4)));
}

// phaseAtTime(time, quantum)
napi_value PhaseAtTime(napi_env env, napi_callback_info info) {
  ARGS(2);
  auto state = link().captureAppSessionState();
  return num(env, state.phaseAtTime(toMicros(arg(env, args, argc, 0, 0)), arg(env, args, argc, 1, 4)));
}

// timeAtBeat(beat, quantum)
napi_value TimeAtBeat(napi_env env, napi_callback_info info) {
  ARGS(2);
  auto state = link().captureAppSessionState();
  return num(env, fromMicros(state.timeAtBeat(arg(env, args, argc, 0, 0), arg(env, args, argc, 1, 4))));
}

// requestBeatAtTime(beat, time, quantum): alone, beat lands at time; with
// peers, it lands at the next time whose phase matches (quantised start).
napi_value RequestBeatAtTime(napi_env env, napi_callback_info info) {
  ARGS(3);
  auto& l = link();
  auto state = l.captureAppSessionState();
  state.requestBeatAtTime(arg(env, args, argc, 0, 0), toMicros(arg(env, args, argc, 1, 0)),
                          arg(env, args, argc, 2, 4));
  l.commitAppSessionState(state);
  return nullptr;
}

napi_value IsPlaying(napi_env env, napi_callback_info) {
  return boolean(env, link().captureAppSessionState().isPlaying());
}

// setIsPlaying(playing, time)
napi_value SetIsPlaying(napi_env env, napi_callback_info info) {
  ARGS(2);
  auto& l = link();
  auto state = l.captureAppSessionState();
  state.setIsPlaying(argBool(env, args, argc, 0),
                     toMicros(arg(env, args, argc, 1, fromMicros(l.clock().micros()))));
  l.commitAppSessionState(state);
  return nullptr;
}

// timeForIsPlaying(): when the session's transport started or stopped
napi_value TimeForIsPlaying(napi_env env, napi_callback_info) {
  return num(env, fromMicros(link().captureAppSessionState().timeForIsPlaying()));
}

napi_value Init(napi_env env, napi_value exports) {
  const napi_property_descriptor props[] = {
    {"enable", nullptr, Enable, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"isEnabled", nullptr, IsEnabled, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"enableStartStopSync", nullptr, EnableStartStopSync, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"now", nullptr, Now, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"peers", nullptr, Peers, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"tempo", nullptr, Tempo, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"setTempo", nullptr, SetTempo, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"beatAtTime", nullptr, BeatAtTime, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"phaseAtTime", nullptr, PhaseAtTime, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"timeAtBeat", nullptr, TimeAtBeat, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"requestBeatAtTime", nullptr, RequestBeatAtTime, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"isPlaying", nullptr, IsPlaying, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"setIsPlaying", nullptr, SetIsPlaying, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"timeForIsPlaying", nullptr, TimeForIsPlaying, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
  return exports;
}

}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
