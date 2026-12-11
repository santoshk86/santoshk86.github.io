# singhsk.com

Personal website and technical blog of Santosh Kumar Singh, published at <https://www.singhsk.com>.

The site is built with [Astro](https://astro.build) on the [AstroPaper](https://github.com/satnaing/astro-paper) theme (v7.2.1) and deployed to GitHub Pages by GitHub Actions.

## Requirements

- Node.js 22.23.4 or later (CI uses Node.js 24)
- npm

## Commands

| Command                | Action                                                            |
| ---------------------- | ----------------------------------------------------------------- |
| `npm ci`               | Install the exact dependency versions from `package-lock.json`    |
| `npm run dev`          | Start the dev server at `http://localhost:4321`                   |
| `npm run build`        | Type-check, build `dist/`, and generate the Pagefind search index |
| `npm run preview`      | Serve the production build locally                                |
| `npm run lint`         | Run ESLint                                                        |
| `npm run format:check` | Check formatting with Prettier                                    |

Search only works after `npm run build`, because the index is generated from the built site.

## Writing a post

Create `src/content/posts/YYYY/MM/<slug>.md`. The folder path and file name become the post address: `/posts/YYYY/MM/<slug>/`.

```yaml
---
title: "Post title"
pubDatetime: 2026-08-24T12:00:00Z
description: "One or two sentences shown in post lists, search results, and link previews."
series: cloud-native-dotnet10
tags:
  - dotnet
  - advanced
---
```

- `series` is optional. Valid ids are listed in `src/data/series.ts`; posts in a series get a "Part N of M" label and previous/next part links.
- Posts dated after the build day are hidden until a build runs on or after that day. Set `draft: true` to keep a post unpublished.

## Project layout

| Path                     | Contents                                                                   |
| ------------------------ | -------------------------------------------------------------------------- |
| `astro-paper.config.ts`  | Site title, author, social links, share links, and theme features          |
| `astro.config.ts`        | Astro integrations, Markdown, fonts, and redirects from old addresses      |
| `src/content/posts/`     | Blog posts                                                                 |
| `src/content/pages/`     | About and CV pages                                                         |
| `src/content/portfolio/` | Portfolio entries                                                          |
| `src/data/`              | Series definitions and the external reading list                           |
| `src/pages/`             | Routes, including home, series, portfolio, CV, reading list, and RSS feeds |
| `src/styles/theme.css`   | Light and dark colour tokens and fonts                                     |
| `public/`                | Static files copied as-is, including `CNAME` and the favicon               |

## Deployment

Pushing to `main` runs `.github/workflows/deploy.yml`, which builds the site with `withastro/action` and publishes it with `actions/deploy-pages`. In the repository settings, **Pages → Source** must be set to **GitHub Actions**. The custom domain comes from `public/CNAME`.

## License

The site code is based on AstroPaper and is available under the MIT License in `LICENSE`. Article content is © Santosh Kumar Singh.
