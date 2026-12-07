# MixHog brand

Not deployed (outside `prod-files/`). The hedgehog's spines are spectrum-analyzer bars, with one amber "peak" bar.

| File | Use |
|---|---|
| `mixhog-icon.svg` | App icon: the mark on a dark rounded square. Master file for every icon size. |
| `mixhog-mark.svg` | The hedgehog alone, transparent background (site header, plugin header, dark pages). |
| `mixhog-icon-512.png`, `-192.png` | Web app manifest icons |
| `mixhog-icon-180.png` | `apple-touch-icon` |
| `mixhog-mark-512.png` | Transparent PNG for places that can't take SVG |
| `favicon.ico` | 16, 32 and 48 px |
| `mixhog-logo-source.webp` | The original generated artwork the SVGs were traced from (potrace, one pass per colour; the eye and nose are drawn as true circles, the nose in charcoal `#262b2d` so it shows against the background) |

Colours: teal `#2dd4bf` (the site's accent; the spikes use a subtle top-to-bottom gradient `#43dfca` → `#22bfab`), amber `#fbbf24` (gradient `#fcca3c` → `#f6b21a`), cream `#f7dfc2`, nose `#262b2d`, background / eye `#0b1214`.

The cream face is low-contrast on light backgrounds: use the icon (with its dark square) there, not the bare mark.
Gradients use objectBoundingBox with y1=1 → y2=0 because potrace's group flips the y axis.
