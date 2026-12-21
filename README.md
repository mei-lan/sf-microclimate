# San Francisco, right now

A zoomable isometric pixel-art map of San Francisco showing live fog, sun and rain, and live transit vehicles.

Map drawn from © OpenStreetMap contributors and Mapzen terrain tiles. Weather uses calibrated NOAA GOES-18 scan files and NOAA MRMS radar. Transit positions from 511 SF Bay via Catenary Maps; Muni route lines from SFMTA.

The city opens as soon as its two overview tiles load. Live weather and the last hour of replay scans appear as they become available.

[Traffic](https://mei-lan.github.io/sf-microclimate/?traffic=1) opens the [Waze Live Map](https://developers.google.com/waze/iframe) beside the city. The pixel map highlights [SFMTA street and lane closure permits](https://data.sf.gov/Transportation/Temporary-Street-Closures/8x25-yybr) during their scheduled hours. Actual closures may differ. Both sources load only when Traffic is enabled. No API key is needed.

Run the tests with `node --test tests/*.test.cjs` from the published project directory.
