# San Francisco, right now

A zoomable isometric pixel-art map of San Francisco showing live fog, sun and rain, and live transit vehicles.

Map drawn from © OpenStreetMap contributors and Mapzen terrain tiles. Weather uses calibrated NOAA GOES-18 scan files and NOAA MRMS radar. Transit positions from 511 SF Bay via Catenary Maps; Muni route lines from SFMTA.

The city opens as soon as its two overview tiles load. Live weather and the last hour of replay scans appear as they become available.

[Traffic](https://mei-lan.github.io/sf-microclimate/?traffic=1) colors freeway segments near [Caltrans PeMS](https://pems.dot.ca.gov/) sensors. Tap a colored segment to see speeds by direction. The browser reads [District 4 five-minute averages](https://pems.dot.ca.gov/feeds/D4/Data/5min/5minagg_latest.txt) via [cors.dev](https://cors.dev/). Speeds omit fully imputed stations and intervals starting over 30 minutes ago. Car motion preserves relative speeds across road angles. Zooming in increases the visible travel distance. Faster cars leave longer trails. Cars are red below 25 mph, amber from 25 to under 50 mph, and green at 50 mph or more in either direction. Ivory cars on gray roads use estimates based on road class and speed limits. Car counts are illustrative. The road network includes major streets, freeways and ramps from [OpenStreetMap](https://www.openstreetmap.org/copyright). The pixel map highlights [SFMTA street and lane closure permits](https://data.sf.gov/Transportation/Temporary-Street-Closures/8x25-yybr) during their permit windows only on matching segments with current speed data. Tap purple for the reason, published hours and scheduled reopening or permit end. Actual closures may differ. Both sources load only when Traffic is enabled. No API key is needed.

Run the tests with `node --test tests/*.test.cjs` from the published project directory.
