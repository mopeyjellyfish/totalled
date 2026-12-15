# Release audio sources

The clips in `audio-samples/` use [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) material. Each ID matches an MP3 and its entry in the manifest. The mixes use cuts, filtering, speed changes, fades and layered foley. The fictional engines share recordings across vehicles and RPM ranges. The main bank uses mono 44.1 kHz variable bitrate MP3s. The race-only engine regions, compressor and gearbox use 48 kHz. The game adds spatial positioning and reflections during playback.

- [BigSoundBank](https://bigsoundbank.com/) by Joseph Sardin
- `ui/` [51 UI Sound Effects](https://opengameart.org/content/51-ui-sound-effects-buttons-switches-and-clicks) by Kenney
- `foley/` [100 CC0 SFX](https://opengameart.org/content/100-cc0-sfx) by rubberduck
- `car/` [Car Sound Effects Pack](https://opengameart.org/content/car-sound-effects-pack-low-quality) by GGBotNet

Run `python3 tools/build_contact_audio.py SOURCE_DIR FOLEY_DIR` with the numbered BigSoundBank MP3s and the rubberduck OGGs to rebuild the contact and loose-surface mixes. Each impact combines a damped body sound with shorter layers specific to the material.

| Clip ID | Original recordings and pack filenames |
| --- | --- |
| `aero_wind_rush_loop` | [wind-s0595](https://bigsoundbank.com/wind-s0595.html) |
| `backfire_pop_1` | [Car backfires](https://freesound.org/people/craigsmith/sounds/675723/) |
| `backfire_pop_2` | [Car backfires](https://freesound.org/people/craigsmith/sounds/675723/) |
| `brake_lockup_crunch_1` | [screeching-tires-1-s2368](https://bigsoundbank.com/screeching-tires-1-s2368.html), [bike-on-gravel-mtb-1-s1284](https://bigsoundbank.com/bike-on-gravel-mtb-1-s1284.html) |
| `brake_lockup_crunch_2` | [bike-on-gravel-mtb-2-s1285](https://bigsoundbank.com/bike-on-gravel-mtb-2-s1285.html), [bike-brake-1-s1087](https://bigsoundbank.com/bike-brake-1-s1087.html) |
| `brake_pad_grind_loop` | [metal-grinding-s0779](https://bigsoundbank.com/metal-grinding-s0779.html) |
| `brake_squeal_loop` | [bike-brake-2-s1088](https://bigsoundbank.com/bike-brake-2-s1088.html) |
| `bumper_drag_loop` | [metal-grinding-s0779](https://bigsoundbank.com/metal-grinding-s0779.html) |
| `cabin_chassis_rumble_loop` | [car-interior-80km-h-s0505](https://bigsoundbank.com/car-interior-80km-h-s0505.html) |
| `cessna_prop_loop` | [passage-of-small-propeller-plane-s2478](https://bigsoundbank.com/passage-of-small-propeller-plane-s2478.html) |
| `chassis_creak_1` | [squeaks-of-trailer-handbrake-s1231](https://bigsoundbank.com/squeaks-of-trailer-handbrake-s1231.html) |
| `crash_concrete_1` | `foley/slam_02.ogg`, [car-door-1-s0971](https://bigsoundbank.com/car-door-1-s0971.html), [fall-of-stone-s1022](https://bigsoundbank.com/fall-of-stone-s1022.html), [wheelbarrow-of-limestone-reversed-s1634](https://bigsoundbank.com/wheelbarrow-of-limestone-reversed-s1634.html) |
| `crash_concrete_2` | `foley/slam_03.ogg`, [car-trunk-2-s1525](https://bigsoundbank.com/car-trunk-2-s1525.html), [fall-of-stone-s1022](https://bigsoundbank.com/fall-of-stone-s1022.html), [wheelbarrow-of-limestone-reversed-s1634](https://bigsoundbank.com/wheelbarrow-of-limestone-reversed-s1634.html) |
| `crash_hay_1` | `foley/slam_06.ogg`, [bike-on-gravel-mtb-1-s1284](https://bigsoundbank.com/bike-on-gravel-mtb-1-s1284.html) |
| `crash_metal_heavy_1` | `foley/slam_02.ogg`, [car-door-1-s0971](https://bigsoundbank.com/car-door-1-s0971.html), [fall-2-sheet-steel-bars-1-s1776](https://bigsoundbank.com/fall-2-sheet-steel-bars-1-s1776.html), [wheelbarrow-of-limestone-reversed-s1634](https://bigsoundbank.com/wheelbarrow-of-limestone-reversed-s1634.html), [car-door-s0655](https://bigsoundbank.com/car-door-s0655.html) |
| `crash_metal_heavy_2` | `foley/slam_03.ogg`, [car-trunk-2-s1525](https://bigsoundbank.com/car-trunk-2-s1525.html), [fall-2-sheet-steel-bars-3-s1778](https://bigsoundbank.com/fall-2-sheet-steel-bars-3-s1778.html), [wheelbarrow-of-limestone-reversed-s1634](https://bigsoundbank.com/wheelbarrow-of-limestone-reversed-s1634.html), [car-door-s0655](https://bigsoundbank.com/car-door-s0655.html) |
| `crash_metal_heavy_3` | `foley/slam_04.ogg`, [car-hood-closing-s0119](https://bigsoundbank.com/car-hood-closing-s0119.html), [falling-sheet-steel-bar-2-s1772](https://bigsoundbank.com/falling-sheet-steel-bar-2-s1772.html), [wheelbarrow-of-limestone-reversed-s1634](https://bigsoundbank.com/wheelbarrow-of-limestone-reversed-s1634.html), [car-door-s0655](https://bigsoundbank.com/car-door-s0655.html) |
| `crash_metal_light_1` | `foley/slam_02.ogg`, [car-hood-closing-s0119](https://bigsoundbank.com/car-hood-closing-s0119.html) |
| `crash_metal_light_2` | `foley/slam_03.ogg`, [car-hood-closing-s0119](https://bigsoundbank.com/car-hood-closing-s0119.html) |
| `crash_metal_med_1` | `foley/slam_02.ogg`, [car-door-1-s0971](https://bigsoundbank.com/car-door-1-s0971.html), [fall-2-sheet-steel-bars-1-s1776](https://bigsoundbank.com/fall-2-sheet-steel-bars-1-s1776.html) |
| `crash_metal_med_2` | `foley/slam_03.ogg`, [car-trunk-2-s1525](https://bigsoundbank.com/car-trunk-2-s1525.html), [fall-2-sheet-steel-bars-3-s1778](https://bigsoundbank.com/fall-2-sheet-steel-bars-3-s1778.html) |
| `crash_post_wood_1` | `foley/wooden_01.ogg`, `foley/hit_02.ogg` |
| `crash_post_wood_2` | `foley/wooden_03.ogg`, `foley/slam_01.ogg` |
| `crash_skidplate_1` | `foley/slam_02.ogg`, [jumping-on-dirt-road-1-s1837](https://bigsoundbank.com/jumping-on-dirt-road-1-s1837.html), [wheelbarrow-of-limestone-reversed-s1634](https://bigsoundbank.com/wheelbarrow-of-limestone-reversed-s1634.html) |
| `crash_skidplate_2` | `foley/slam_03.ogg`, [jumping-on-dirt-road-1-s1837](https://bigsoundbank.com/jumping-on-dirt-road-1-s1837.html), [wheelbarrow-of-limestone-reversed-s1634](https://bigsoundbank.com/wheelbarrow-of-limestone-reversed-s1634.html) |
| `crash_steel_struct_1` | `foley/slam_02.ogg`, [car-door-1-s0971](https://bigsoundbank.com/car-door-1-s0971.html), [fall-2-sheet-steel-bars-1-s1776](https://bigsoundbank.com/fall-2-sheet-steel-bars-1-s1776.html) |
| `crash_steel_struct_2` | `foley/slam_03.ogg`, [car-trunk-2-s1525](https://bigsoundbank.com/car-trunk-2-s1525.html), [fall-2-sheet-steel-bars-3-s1778](https://bigsoundbank.com/fall-2-sheet-steel-bars-3-s1778.html) |
| `crash_tyre_1` | `foley/slam_02.ogg`, [jumping-on-dirt-road-1-s1837](https://bigsoundbank.com/jumping-on-dirt-road-1-s1837.html) |
| `crash_tyre_2` | `foley/slam_03.ogg`, [jumping-on-dirt-road-1-s1837](https://bigsoundbank.com/jumping-on-dirt-road-1-s1837.html) |
| `damper_whoosh_1` | [pneumatic-brake-released-s1490](https://bigsoundbank.com/pneumatic-brake-released-s1490.html) |
| `damper_whoosh_2` | [pneumatic-brake-released-s1490](https://bigsoundbank.com/pneumatic-brake-released-s1490.html) |
| `debris_metal_tail_1` | [wheelbarrow-of-limestone-reversed-s1634](https://bigsoundbank.com/wheelbarrow-of-limestone-reversed-s1634.html), [fall-2-sheet-steel-bars-1-s1776](https://bigsoundbank.com/fall-2-sheet-steel-bars-1-s1776.html) |
| `debris_metal_tail_2` | [wheelbarrow-of-limestone-reversed-s1634](https://bigsoundbank.com/wheelbarrow-of-limestone-reversed-s1634.html), [fall-2-sheet-steel-bars-3-s1778](https://bigsoundbank.com/fall-2-sheet-steel-bars-3-s1778.html) |
| `eng_asti_decel` | [damaged-muffler-3-parked-car-s1571](https://bigsoundbank.com/damaged-muffler-3-parked-car-s1571.html) |
| `eng_asti_idle` | [car-starting-and-departure-s0189](https://bigsoundbank.com/car-starting-and-departure-s0189.html) |
| `eng_asti_mid` | [car-starting-and-departure-s0189](https://bigsoundbank.com/car-starting-and-departure-s0189.html), [damaged-muffler-1-parked-car-s0673](https://bigsoundbank.com/damaged-muffler-1-parked-car-s0673.html) |
| `eng_asti_rev` | [car-starting-and-departure-s0189](https://bigsoundbank.com/car-starting-and-departure-s0189.html), [damaged-muffler-accelerations-parked-car-s0675](https://bigsoundbank.com/damaged-muffler-accelerations-parked-car-s0675.html) |
| `eng_bison_decel` | [ac-cobra-engine-s0534](https://bigsoundbank.com/ac-cobra-engine-s0534.html) |
| `eng_bison_idle` | [ac-cobra-engine-s0534](https://bigsoundbank.com/ac-cobra-engine-s0534.html) |
| `eng_bison_mid` | [ac-cobra-engine-s0534](https://bigsoundbank.com/ac-cobra-engine-s0534.html), [truck-engine-s1145](https://bigsoundbank.com/truck-engine-s1145.html) |
| `eng_bison_rev` | [ac-cobra-engine-s0534](https://bigsoundbank.com/ac-cobra-engine-s0534.html), [truck-engine-big-accelerations-s1147](https://bigsoundbank.com/truck-engine-big-accelerations-s1147.html) |
| `eng_ironclad_decel` | [ac-cobra-engine-s0534](https://bigsoundbank.com/ac-cobra-engine-s0534.html) |
| `eng_ironclad_idle` | [ac-cobra-engine-s0534](https://bigsoundbank.com/ac-cobra-engine-s0534.html) |
| `eng_ironclad_mid` | [ac-cobra-engine-s0534](https://bigsoundbank.com/ac-cobra-engine-s0534.html) |
| `eng_ironclad_rev` | [damaged-muffler-accelerations-parked-car-s0675](https://bigsoundbank.com/damaged-muffler-accelerations-parked-car-s0675.html), [ac-cobra-engine-s0534](https://bigsoundbank.com/ac-cobra-engine-s0534.html) |
| `eng_sierra_decel` | [truck-engine-s1145](https://bigsoundbank.com/truck-engine-s1145.html) |
| `eng_sierra_idle` | [truck-engine-s1145](https://bigsoundbank.com/truck-engine-s1145.html) |
| `eng_sierra_mid` | [truck-engine-s1145](https://bigsoundbank.com/truck-engine-s1145.html), [truck-engine-small-accelerations-s1146](https://bigsoundbank.com/truck-engine-small-accelerations-s1146.html) |
| `eng_sierra_rev` | [truck-engine-s1145](https://bigsoundbank.com/truck-engine-s1145.html), [truck-engine-big-accelerations-s1147](https://bigsoundbank.com/truck-engine-big-accelerations-s1147.html) |
| `eng_valkyrie_decel` | [car-starting-and-departure-s0189](https://bigsoundbank.com/car-starting-and-departure-s0189.html) |
| `eng_valkyrie_idle` | [damaged-muffler-3-parked-car-s1571](https://bigsoundbank.com/damaged-muffler-3-parked-car-s1571.html) |
| `eng_valkyrie_mid` | [damaged-muffler-1-parked-car-s0673](https://bigsoundbank.com/damaged-muffler-1-parked-car-s0673.html), [damaged-muffler-3-parked-car-s1571](https://bigsoundbank.com/damaged-muffler-3-parked-car-s1571.html) |
| `eng_valkyrie_rev` | [damaged-muffler-accelerations-parked-car-s0675](https://bigsoundbank.com/damaged-muffler-accelerations-parked-car-s0675.html), [damaged-muffler-3-parked-car-s1571](https://bigsoundbank.com/damaged-muffler-3-parked-car-s1571.html) |
| `eng_viper_decel` | [ford-courier-engine-s0896](https://bigsoundbank.com/ford-courier-engine-s0896.html) |
| `eng_viper_idle` | [ford-courier-engine-s0896](https://bigsoundbank.com/ford-courier-engine-s0896.html) |
| `eng_viper_mid` | [damaged-muffler-3-parked-car-s1571](https://bigsoundbank.com/damaged-muffler-3-parked-car-s1571.html), [ford-courier-engine-s0896](https://bigsoundbank.com/ford-courier-engine-s0896.html) |
| `eng_viper_rev` | [damaged-muffler-accelerations-parked-car-s0675](https://bigsoundbank.com/damaged-muffler-accelerations-parked-car-s0675.html), [ford-courier-engine-s0896](https://bigsoundbank.com/ford-courier-engine-s0896.html) |
| `engine_seize_1` | `foley/metal_10.ogg`, `car/Car_Engine_Turning_Off.ogg`, [bike-brake-1-s1087](https://bigsoundbank.com/bike-brake-1-s1087.html) |
| `env_arena_crowd_loop` | [applause-600-people-s0021](https://bigsoundbank.com/applause-600-people-s0021.html) |
| `env_crowd_gasp_1` | [applause-300-people-s0020](https://bigsoundbank.com/applause-300-people-s0020.html) |
| `env_garage_ambience_loop` | [wind-in-a-tree-s0659](https://bigsoundbank.com/wind-in-a-tree-s0659.html), [car-on-a-road-s1286](https://bigsoundbank.com/car-on-a-road-s1286.html), [ventilation-3-s2434](https://bigsoundbank.com/ventilation-3-s2434.html) |
| `env_night_crickets_loop` | [field-cricket-s1020](https://bigsoundbank.com/field-cricket-s1020.html) |
| `env_valley_wind_calm_loop` | [wind-in-a-tree-s0659](https://bigsoundbank.com/wind-in-a-tree-s0659.html) |
| `flat_tyre_rim_loop` | [bike-on-gravel-mtb-2-s1285](https://bigsoundbank.com/bike-on-gravel-mtb-2-s1285.html) |
| `garage_latch_1` | `car/Car_Hood_Open.ogg` |
| `garage_paper_1` | `foley/paper_03.ogg` |
| `garage_paper_2` | `foley/paper_04.ogg` |
| `garage_pin_1` | `ui/switch2.wav` |
| `garage_pin_2` | `ui/switch3.wav` |
| `garage_rev_1` | [motor-car-1-s0290](https://bigsoundbank.com/motor-car-1-s0290.html) |
| `garage_rev_2` | [car-engine-2-s0291](https://bigsoundbank.com/car-engine-2-s0291.html) |
| `garage_stamp_1` | `foley/wooden_02.ogg` |
| `garage_stamp_2` | `foley/wooden_01.ogg` |
| `gear_shift_clunk_1` | [Elantra gear selector](https://freesound.org/people/microman502/sounds/865231/) |
| `glass_crack_1` | `foley/glass_01.ogg`, [broken-glass-s0771](https://bigsoundbank.com/broken-glass-s0771.html) |
| `glass_shatter_1` | [glass-burst-s0148](https://bigsoundbank.com/glass-burst-s0148.html) |
| `glass_shatter_2` | [broken-glass-s0771](https://bigsoundbank.com/broken-glass-s0771.html), [glass-burst-s0148](https://bigsoundbank.com/glass-burst-s0148.html) |
| `gravel_ping_1` | [fall-of-stone-s1022](https://bigsoundbank.com/fall-of-stone-s1022.html) |
| `gravel_ping_2` | [fall-of-stone-s1022](https://bigsoundbank.com/fall-of-stone-s1022.html) |
| `gravel_ping_3` | [fall-of-stone-s1022](https://bigsoundbank.com/fall-of-stone-s1022.html) |
| `handbrake_pull_1` | [handbrake-activated-1-s3100](https://bigsoundbank.com/handbrake-activated-1-s3100.html) |
| `horn_loop` | [recent-car-horn-2-s0258](https://bigsoundbank.com/recent-car-horn-2-s0258.html) |
| `hot_exhaust_tick_1` | `foley/metal_02.ogg` |
| `hot_exhaust_tick_2` | `foley/metal_03.ogg` |
| `lap_bell_1` | `foley/bell_01.ogg` |
| `mud_squelch_1` | [steps-in-the-mud-s0495](https://bigsoundbank.com/steps-in-the-mud-s0495.html) |
| `mud_squelch_2` | [steps-in-the-mud-s0495](https://bigsoundbank.com/steps-in-the-mud-s0495.html) |
| `part_plastic_snap_1` | `ui/switch12.wav`, `foley/hit_01.ogg` |
| `part_snap_metal_1` | [car-door-1-s0971](https://bigsoundbank.com/car-door-1-s0971.html), [fall-2-sheet-steel-bars-1-s1776](https://bigsoundbank.com/fall-2-sheet-steel-bars-1-s1776.html) |
| `part_snap_metal_2` | [car-trunk-2-s1525](https://bigsoundbank.com/car-trunk-2-s1525.html), [fall-2-sheet-steel-bars-3-s1778](https://bigsoundbank.com/fall-2-sheet-steel-bars-3-s1778.html) |
| `radiator_steam_loop` | [air-leak-s1486](https://bigsoundbank.com/air-leak-s1486.html) |
| `rain_cabin_roof_loop` | [big-rain-on-car-roof-s1294](https://bigsoundbank.com/big-rain-on-car-roof-s1294.html) |
| `rain_storm_ext_loop` | [rain-on-concrete-s1289](https://bigsoundbank.com/rain-on-concrete-s1289.html) |
| `rival_wreck_1` | [car-door-s0655](https://bigsoundbank.com/car-door-s0655.html), [fall-2-sheet-steel-bars-3-s1778](https://bigsoundbank.com/fall-2-sheet-steel-bars-3-s1778.html), [glass-burst-s0148](https://bigsoundbank.com/glass-burst-s0148.html) |
| `rival_wreck_2` | [car-door-3-s1524](https://bigsoundbank.com/car-door-3-s1524.html), [fall-2-sheet-steel-bars-1-s1776](https://bigsoundbank.com/fall-2-sheet-steel-bars-1-s1776.html), [broken-glass-s0771](https://bigsoundbank.com/broken-glass-s0771.html) |
| `scrape_metal_loop` | [metal-grinding-s0779](https://bigsoundbank.com/metal-grinding-s0779.html) |
| `scrape_tyre_loop` | [jumping-on-dirt-road-1-s1837](https://bigsoundbank.com/jumping-on-dirt-road-1-s1837.html), [bike-on-gravel-mtb-1-s1284](https://bigsoundbank.com/bike-on-gravel-mtb-1-s1284.html) |
| `shaft_snap_1` | `foley/metal_03.ogg`, `foley/slam_05.ogg` |
| `sparks_crackle_loop` | [big-branching-fire-1-s0987](https://bigsoundbank.com/big-branching-fire-1-s0987.html) |
| `starter_crank_1` | [ac-cobra-engine-s0534](https://bigsoundbank.com/ac-cobra-engine-s0534.html) |
| `stinger_start_beep_1` | [recent-car-horn-1-s0257](https://bigsoundbank.com/recent-car-horn-1-s0257.html) |
| `stinger_start_go_1` | [pneumatic-horn-double-1-s1830](https://bigsoundbank.com/pneumatic-horn-double-1-s1830.html) |
| `stinger_takedown_1` | [fall-2-sheet-steel-bars-3-s1778](https://bigsoundbank.com/fall-2-sheet-steel-bars-3-s1778.html), `foley/gong_02.ogg` |
| `switch_click_1` | `ui/switch15.wav` |
| `thunder_close_1` | [thunder-6-s3179](https://bigsoundbank.com/thunder-6-s3179.html) |
| `thunder_close_2` | [thunder-3-s3114](https://bigsoundbank.com/thunder-3-s3114.html) |
| `thunder_close_3` | [thunder-4-s3115](https://bigsoundbank.com/thunder-4-s3115.html) |
| `thunder_distant_1` | [thunder-2-s3113](https://bigsoundbank.com/thunder-2-s3113.html) |
| `thunder_distant_2` | [thunder-5-s3116](https://bigsoundbank.com/thunder-5-s3116.html) |
| `thunder_distant_3` | [thunder-7-s3180](https://bigsoundbank.com/thunder-7-s3180.html) |
| `turbo_flutter_1` | [Turbo spool and blow-off](https://freesound.org/people/EwanPenman11/sounds/659544/) |
| `turbo_flutter_2` | [Turbo spool and blow-off](https://freesound.org/people/EwanPenman11/sounds/659544/) |
| `tyre_blowout_1` | [pneumatic-brake-released-s1490](https://bigsoundbank.com/pneumatic-brake-released-s1490.html), [balloon-burst-s0551](https://bigsoundbank.com/balloon-burst-s0551.html) |
| `tyre_blowout_2` | [pneumatic-brake-released-s1490](https://bigsoundbank.com/pneumatic-brake-released-s1490.html), [balloon-burst-s0551](https://bigsoundbank.com/balloon-burst-s0551.html) |
| `tyre_roll_dirt_loop` | [bike-on-gravel-mtb-1-s1284](https://bigsoundbank.com/bike-on-gravel-mtb-1-s1284.html) |
| `tyre_roll_tarmac_loop` | [car-on-a-road-s1286](https://bigsoundbank.com/car-on-a-road-s1286.html) |
| `tyre_skid_grass_loop` | [running-in-the-tall-grass-s1843](https://bigsoundbank.com/running-in-the-tall-grass-s1843.html), [steps-in-the-long-grass-s0855](https://bigsoundbank.com/steps-in-the-long-grass-s0855.html) |
| `tyre_skid_gravel_loop` | [bike-on-gravel-mtb-2-s1285](https://bigsoundbank.com/bike-on-gravel-mtb-2-s1285.html) |
| `tyre_skid_mud_loop` | [steps-in-the-mud-s0495](https://bigsoundbank.com/steps-in-the-mud-s0495.html), [splash-big-1-s1519](https://bigsoundbank.com/splash-big-1-s1519.html), [jumping-on-dirt-road-1-s1837](https://bigsoundbank.com/jumping-on-dirt-road-1-s1837.html) |
| `tyre_skid_sand_loop` | [wheelbarrow-of-limestone-reversed-s1634](https://bigsoundbank.com/wheelbarrow-of-limestone-reversed-s1634.html), [bike-on-gravel-mtb-1-s1284](https://bigsoundbank.com/bike-on-gravel-mtb-1-s1284.html) |
| `tyre_skid_snow_loop` | [steps-in-the-snow-3-s3363](https://bigsoundbank.com/steps-in-the-snow-3-s3363.html), [on-snow-s0208](https://bigsoundbank.com/on-snow-s0208.html) |
| `tyre_skid_soil_loop` | [bike-on-gravel-mtb-1-s1284](https://bigsoundbank.com/bike-on-gravel-mtb-1-s1284.html), [jumping-on-dirt-road-1-s1837](https://bigsoundbank.com/jumping-on-dirt-road-1-s1837.html) |
| `tyre_skid_tarmac_loop` | [screeching-tires-1-s2368](https://bigsoundbank.com/screeching-tires-1-s2368.html) |
| `tyre_skid_water_loop` | [splash-big-1-s1519](https://bigsoundbank.com/splash-big-1-s1519.html), [splash-big-2-s1520](https://bigsoundbank.com/splash-big-2-s1520.html), [rain-on-concrete-s1289](https://bigsoundbank.com/rain-on-concrete-s1289.html) |
| `tyre_skid_wet_tarmac_loop` | [rain-on-concrete-s1289](https://bigsoundbank.com/rain-on-concrete-s1289.html), [screeching-tires-2-s2369](https://bigsoundbank.com/screeching-tires-2-s2369.html), [car-on-a-road-s1286](https://bigsoundbank.com/car-on-a-road-s1286.html) |
| `valley_birds_loop` | [awakening-birds-s0222](https://bigsoundbank.com/awakening-birds-s0222.html) |
| `water_splash_1` | [splash-big-1-s1519](https://bigsoundbank.com/splash-big-1-s1519.html) |
| `water_splash_2` | [splash-big-2-s1520](https://bigsoundbank.com/splash-big-2-s1520.html) |
| `water_spray_loop` | [rain-on-concrete-s1289](https://bigsoundbank.com/rain-on-concrete-s1289.html) |
| `wind_storm_pine_loop` | [strong-wind-and-trees-1-s1450](https://bigsoundbank.com/strong-wind-and-trees-1-s1450.html) |
| `wiper_dry_1` | [windshield-wipers-slow-s1509](https://bigsoundbank.com/windshield-wipers-slow-s1509.html) |
| `wiper_wet_1` | [windshield-wipers-slow-s1509](https://bigsoundbank.com/windshield-wipers-slow-s1509.html) |

## Race-only powertrain banks

Run `python3 tools/build_powertrains.py SOURCE_DIR` after the contact build.
Use the four-digit BigSoundBank MP3s listed below and save each Freesound
HQ MP3 as its numeric ID followed by `.mp3`. All these recordings are CC0.
The HQ files are compressed sources. The game ships only edited cuts.

| Source | Credit | File for rebuild |
| --- | --- | --- |
| [Impreza launch limiter](https://freesound.org/people/t33kno/sounds/369797/) | t33kno | [369797.mp3](https://cdn.freesound.org/previews/369/369797_6850406-hq.mp3) |
| [Scion FR-S dyno](https://freesound.org/people/dezoris/sounds/183654/) | dezoris | [183654.mp3](https://cdn.freesound.org/previews/183/183654_89652-hq.mp3) |
| [Turbo Supra dyno](https://freesound.org/people/editboy23/sounds/496171/) | editboy23 | [496171.mp3](https://cdn.freesound.org/previews/496/496171_1784475-hq.mp3) |
| [V8 dyno pulls](https://freesound.org/people/Ears68/sounds/213665/) | Ears68 | [213665.mp3](https://cdn.freesound.org/previews/213/213665_2214631-hq.mp3) |
| [Porsche 911 street pass](https://freesound.org/people/mharo/sounds/55727/) | mharo | [55727.mp3](https://cdn.freesound.org/previews/55/55727_267249-hq.mp3) |
| [IZ-412 intake side](https://freesound.org/people/Mihacappy/sounds/871322/) | Mihacappy | [871322.mp3](https://cdn.freesound.org/previews/871/871322_10594370-hq.mp3) |
| [Car backfires](https://freesound.org/people/craigsmith/sounds/675723/) | craigsmith | [675723.mp3](https://cdn.freesound.org/previews/675/675723_2524442-hq.mp3) |
| [Elantra gear selector](https://freesound.org/people/microman502/sounds/865231/) | microman502 | [865231.mp3](https://cdn.freesound.org/previews/865/865231_13610145-hq.mp3) |
| [Turbo spool and blow-off](https://freesound.org/people/EwanPenman11/sounds/659544/) | EwanPenman11 | [659544.mp3](https://cdn.freesound.org/previews/659/659544_13241413-hq.mp3) |

Each race bank carries five drive regions and five overrun regions. Higher drive
regions use the loaded pulls listed below. The builder estimates firing phase from
the recordings and aligns cuts to authored RPM anchors. The index stores hashes
of the MP3 sources. The next region uses a separate cut of 871322 for intake
noise on petrol cars and 1147 for the diesel. The last two regions on petrol
cars hold a filtered excerpt of 369797. The player selects a short accent at
cut entry and lets the crank-aligned exhaust sustain through the hold. These are shared donor recordings, not simultaneous microphone tracks.
Skip the loop splicer for all six banks to preserve region boundaries.

| Clip ID | Base and additional loaded recordings |
| --- | --- |
| `power_asti` | [Car engine 2](https://bigsoundbank.com/car-engine-2-s0291.html), 183654 |
| `power_ironclad` | [AC Cobra engine](https://bigsoundbank.com/ac-cobra-engine-s0534.html), 213665 |
| `power_sierra` | [Truck engine big accelerations](https://bigsoundbank.com/truck-engine-big-accelerations-s1147.html) |
| `power_viper` | [Aston Martin acceleration](https://bigsoundbank.com/acceleration-aston-martin-s0600.html), 55727 |
| `power_bison` | [Truck engine small accelerations](https://bigsoundbank.com/truck-engine-small-accelerations-s1146.html), 213665 |
| `power_valkyrie` | [Damaged muffler accelerations](https://bigsoundbank.com/damaged-muffler-accelerations-parked-car-s0675.html), 496171 |
| `compressor_loop` | 496171, high band of the dyno pull |
| `transmission_loop` | [Car in reverse 3](https://bigsoundbank.com/car-in-reverse-3-s0849.html), filtered gearbox whine |
