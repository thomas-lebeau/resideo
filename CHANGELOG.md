# Changelog

## [4.4.0](https://github.com/thomas-lebeau/resideo/compare/v4.3.0...v4.4.0) (2026-12-28)


### Features

* monitor Onvis smart plugs over Matter ([#173](https://github.com/thomas-lebeau/resideo/issues/173)) ([0d8b257](https://github.com/thomas-lebeau/resideo/commit/0d8b2576c027dbed822e821d8b5cab8845e4af40))
* report Philips Hue rooms and zones ([#169](https://github.com/thomas-lebeau/resideo/issues/169)) ([339d485](https://github.com/thomas-lebeau/resideo/commit/339d485d00441bec63e8c1678d33837a43d70b46))

## [4.3.0](https://github.com/thomas-lebeau/resideo/compare/v4.2.0...v4.3.0) (2026-12-20)


### Features

* **philips-tv:** track current app via Android TV Remote v2 ([#166](https://github.com/thomas-lebeau/resideo/issues/166)) ([2e5e322](https://github.com/thomas-lebeau/resideo/commit/2e5e32210d88689fcc4024d941749eb85082b4b1))

## [4.2.0](https://github.com/thomas-lebeau/resideo/compare/v4.1.0...v4.2.0) (2026-12-20)


### Features

* add automatic daily updates via systemd timer ([#163](https://github.com/thomas-lebeau/resideo/issues/163)) ([91d7dca](https://github.com/thomas-lebeau/resideo/commit/91d7dcaf19d73c3bc57875e0e45e63aef7d6a139))
* Plex viewing events and Aftershow integration ([#162](https://github.com/thomas-lebeau/resideo/issues/162)) ([778cb57](https://github.com/thomas-lebeau/resideo/commit/778cb57bb1def4e1dc5b80720bec580c080e6d4b))

## [4.1.0](https://github.com/thomas-lebeau/resideo/compare/v4.0.0...v4.1.0) (2026-12-04)


### Features

* add Apple Home–style web dashboard backed by Datadog metrics ([#129](https://github.com/thomas-lebeau/resideo/issues/129)) ([5da04b9](https://github.com/thomas-lebeau/resideo/commit/5da04b979d267253c0abe469a317f8661d5a619f))
* **huawei-router:** collect optical diagnostics ([#139](https://github.com/thomas-lebeau/resideo/issues/139)) ([2d93497](https://github.com/thomas-lebeau/resideo/commit/2d93497c41a3a79d42a5faafe32dffb4e9196cf6))
* **huawei-router:** monitor LAN devices and DHCP leases ([#140](https://github.com/thomas-lebeau/resideo/issues/140)) ([c36960f](https://github.com/thomas-lebeau/resideo/commit/c36960fb9a2d86984b989e4fcbe3487abda1b6bc))


### Bug Fixes

* **dishwasher:** resync state when the event stream reconnects ([#147](https://github.com/thomas-lebeau/resideo/issues/147)) ([93838aa](https://github.com/thomas-lebeau/resideo/commit/93838aaab90c2754cdbb72299ad25ee4f02cb993))
* **huawei-router:** parse WAN uptime and traffic stats correctly ([#138](https://github.com/thomas-lebeau/resideo/issues/138)) ([6476817](https://github.com/thomas-lebeau/resideo/commit/64768178ffc7d5bbaa6cc24bcb042728833c85e3))
* **philips-tv:** only report volume and ambilight when the TV is on ([#146](https://github.com/thomas-lebeau/resideo/issues/146)) ([cccfe95](https://github.com/thomas-lebeau/resideo/commit/cccfe95b4578910251ad5283391def46f4fb2eec))
* time out HTTP requests and stop plugin runs from overlapping ([#109](https://github.com/thomas-lebeau/resideo/issues/109)) ([6d2c617](https://github.com/thomas-lebeau/resideo/commit/6d2c617b14734b3a1bf4c056dd29ead6c422d1e5))
