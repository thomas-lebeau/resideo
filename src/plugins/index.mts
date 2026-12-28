import type { PluginConstructor } from "../shared/AbstractPlugin.mts";
import { BalayDishwasher } from "./balay-dishwasher.mts";
import { DHT22 } from "./dht22.mts";
import { EnkiFan } from "./enki-fan.mts";
import { FastSpeedTest } from "./fast-speed-test.mts";
import { OnvisPlug } from "./onvis-plug.mts";
import { PhilipsHue } from "./philips-hue.mts";
import { PhilipsTV } from "./philips-tv.mts";
import { PlexMediaServer } from "./plex-media-server.mts";
import { Resideo } from "./resideo.mts";
import { Thermobeacon } from "./thermobeacon.mts";
import { HuaweiRouter } from "./huawei-router.mts";
import { Transmission } from "./transmission.mts";
import { HomeMonitor } from "./home-monitor.mts";

export const plugins: PluginConstructor[] = [
  BalayDishwasher as unknown as PluginConstructor, // yeah, I know!
  DHT22,
  EnkiFan,
  FastSpeedTest,
  HomeMonitor,
  HuaweiRouter,
  OnvisPlug,
  PhilipsHue,
  PhilipsTV,
  PlexMediaServer,
  Resideo,
  Thermobeacon,
  Transmission,
];
