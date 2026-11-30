# Brand marks

OpenAI, Codex, Claude and Grok SVG marks come from `@lobehub/icons-static-svg`, retrieved 2026-09-26. The original paths are rendered as CSS masks for light and dark themes. The MIT license in this directory applies to the Lobe Icons assets. Brand names and marks belong to their respective owners. [Lobe Icons](https://github.com/lobehub/lobe-icons)

## Official product marks

The storefront serves these SVGs locally and places them directly on the page in product cards and compact views. Sources were verified on 2026-11-30.

| Product | Local assets and treatment | Publisher source |
| --- | --- | --- |
| Devin | Cards use `devin-wordmark.svg` on light surfaces and `devin-wordmark-light.svg` on dark surfaces. The compact mark is `devin.svg`. | [Devin brand assets](https://devin.ai/brand) |
| ElevenLabs | The full `elevenlabs-wordmark.svg` and compact `elevenlabs.svg` symbol use monochrome CSS masks for both themes. | [ElevenLabs brand guidelines and press kit](https://elevenlabs.io/brand) |
| Notion | Light surfaces use `notion.svg`, the original Block. Dark surfaces use `notion-dark.svg`, the official Block with a white outline. | [Notion logo guidelines](https://notion.notion.site/Logos-6331ef1fc18241f8bae8a4b923b05ce4) · [Block](https://www.notion.com/front-static/shared/logos/new-block.svg) · [Outlined Block](https://www.notion.com/front-static/shared/logos/block-sticker.svg) |
| Muse | `muse.svg` retains the original blue gradient at both sizes and in both themes. | [Muse homepage](https://muse.ai/) · [Official SVG](https://muse.ai/images/landing/brand/muse-logo.svg) |

## Duolingo Duo home animation

- Official page: https://www.duolingo.cn/ (retrieved 2026-10-03).
- Original Lottie: https://d35aaqx5ub95lt.cloudfront.net/lottie/splash/50bda50231c0bce1584e982cebfe8f33.json
- Local animation: duolingo-duo-home.json. Retain only the original Duo layers (comp_6) and their root parent; retain the original paths, masks, colors and keyframes. Use the official homepage loop, frames 130–290 at 30 fps. Crop the original composition to x=470, y=300, width=560, height=480 by translating its root parent.
- Local poster: duolingo-duo-home.svg, rendered from the same animation at frame 130 with the same crop. Used for small brand marks, loading/error fallback and reduced-motion preference.
- Runtime: lottie-web light SVG renderer, loaded separately; pause when offscreen or the document is hidden. No remote asset requests at runtime.
- Duolingo retains its trademark/artwork rights; the storefront identifies itself as an independent service provider.
