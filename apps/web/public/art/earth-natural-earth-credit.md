# Natural Earth artwork

`earth-poster.webp` is aero's original Natural Earth globe artwork.
`earth-map.webp` is the land texture produced alongside it. Both were generated locally
from [Natural Earth 1:110m land polygons](https://www.naturalearthdata.com/downloads/110m-physical-vectors/110m-land/).

The source matches [`ne_110m_land.geojson` at tag `v5.1.2`](https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_110m_land.geojson)
byte for byte. Its SHA-256 is `9e0729ee253ca7d7a5c4ae9395fb1902264c5377c52e224d13dd85010e2835d9`.
The data was rasterized with project colors for the equirectangular map
and projected with local lighting for the poster. Rerunning the original
generator with this input reproduced both shipped WebP files byte for byte.

Made with Natural Earth. Its [terms of use](https://www.naturalearthdata.com/about/terms-of-use/)
place its vector data in the public domain.
