# Repository instructions for coding agents

## Scope and intent

This file applies to the entire repository. It is the working agreement for automated agents and human contributors changing this site.

Keep changes small, preserve the site's existing URLs and content, and validate the production build before declaring work complete. A zero exit code is not enough: read the `astro check` summary and the build output for errors, warnings, and hints.

## Technology stack

- **Site generator:** Astro 7 with the AstroPaper theme (v7.2.1), fully static output.
- **Content:** Markdown and MDX in Astro content collections, validated by Zod schemas in `src/content.config.ts`.
- **Styling:** Tailwind CSS 4 with `@tailwindcss/typography`; colour and font tokens in `src/styles/theme.css`.
- **Code highlighting:** Shiki, configured in `astro.config.ts`.
- **Search:** Pagefind index generated from the built site.
- **Social images:** Satori and Sharp generate Open Graph images at build time.
- **Tooling:** npm with a committed `package-lock.json`, TypeScript, ESLint, Prettier.
- **Deployment:** `.github/workflows/deploy.yml` builds with `withastro/action` on Node.js 24 and publishes with `actions/deploy-pages` on pushes to `main`. The custom domain is `public/CNAME`.

## Project structure

| Path | Responsibility |
| --- | --- |
| `astro-paper.config.ts` | Site identity, author, timezone, socials, share links, and theme feature flags. |
| `astro.config.ts` | Integrations, Markdown pipeline, fonts, and `redirects` that keep old Jekyll addresses working. |
| `src/content.config.ts` | Collection schemas for `posts`, `pages`, and `portfolio`. |
| `src/content/posts/YYYY/MM/<slug>.md` | Blog posts. The path determines the URL `/posts/YYYY/MM/<slug>/`. |
| `src/content/pages/` | About (`about.md`) and CV (`cv.md`) content. |
| `src/content/portfolio/` | Portfolio entries; the file name is the URL slug under `/portfolio/`. |
| `src/data/series.ts` | Series ids, titles, levels, and descriptions, in publication order. |
| `src/data/articles.ts` | External reading list shown at `/articles/`. |
| `src/pages/` | Routes: home, posts, series, portfolio, CV, about, archives, tags, search, `/feed.xml`, `/rss.xml`, OG images. |
| `src/components/` | Shared UI, including `SeriesCard.astro` and `SeriesNav.astro`. |
| `src/custom/` | Theme extension points (`Head`, `BodyEnd`, `PostEnd`). `PostEnd` renders series navigation. |
| `src/styles/` | Global utilities, theme tokens, and article typography. |
| `public/` | Static files copied as-is (`CNAME`, favicon). |
| `dist/`, `.astro/`, `node_modules/`, `public/pagefind/` | Generated or local-only. Never hand-edit or commit them. |

## Setup, build, and run commands

Use Node.js 22.23.4 or later (CI uses Node.js 24).

```bash
npm ci                 # install exact locked versions
npm run dev            # dev server at http://localhost:4321
npm run build          # astro check + astro build + pagefind index
npm run preview        # serve dist/ locally
npm run lint           # ESLint
npm run format:check   # Prettier
```

Search works only against a production build (`npm run build` then `npm run preview`). Restart the dev server after editing `astro.config.ts`.

## Dependency policy

- `package-lock.json` is committed and is what CI installs. Change dependencies with `npm install <pkg>` so the lockfile updates in the same change.
- Keep dependency changes narrowly scoped and explain why a dependency is needed.
- Do not run `npm audit fix --force`: it applies breaking upgrades. Evaluate advisories and upgrade deliberately.
- When updating the theme, compare against the AstroPaper release notes and re-check customized files: `Header.astro`, `Footer.astro`, `Breadcrumb.astro`, `Layout.astro`, `index.astro`, `posts/[...slug]/index.astro`, `theme.css`, `typography.css`, and `global.css`.

## Required development workflow

1. Read the relevant config, schema, and nearby files before editing. Follow established patterns.
2. Identify the source of truth. Never fix generated output in `dist/`.
3. Make the smallest coherent change. Avoid drive-by formatting and unrelated upgrades.
4. Run the validation required for the changed area and inspect warnings.
5. Report the files changed, commands run, warnings left, and any checks that could not be performed.

## Content standards

- Every post starts with front matter containing `title`, `pubDatetime`, `description`, and lowercase `tags`. Add `series` when the post belongs to a series in `src/data/series.ts`.
- Write `pubDatetime` as `YYYY-MM-DDT12:00:00Z`. Noon UTC keeps the displayed date correct in the site timezone (`America/Los_Angeles`).
- Posts dated in the future are hidden in production builds until the build date reaches them; use `draft: true` for unpublished work.
- Never move or rename an existing post file: its path is its public URL. If an address must change, add a redirect in `astro.config.ts`.
- Before adding a post, search `src/content/posts/` for the proposed slug. URLs must be unique.
- Quote YAML strings containing colons, quotes, or hash characters. Indent YAML with two spaces.
- Use fenced code blocks with a language identifier. Prettier ignores `src/content/posts` so authored formatting is preserved.
- Preserve factual accuracy, code correctness, and the voice of surrounding content. Do not rewrite unrelated prose.
- Use HTTPS links. External links opened with `target="_blank"` must use `rel="noopener noreferrer"`.
- Add meaningful alt text to informative images and keep headings hierarchical.

## Component and styling standards

- Keep routes thin; put reusable UI in `src/components/`.
- Prefer Tailwind utility classes and the shared utilities in `src/styles/global.css` (`card-surface`, `btn`, `btn-primary`) over inline styles.
- Use the theme tokens (`bg-background`, `text-foreground`, `text-accent`, `bg-surface`, `border-border`, `text-muted-foreground`). New colours must keep at least 4.5:1 contrast in both light and dark themes.
- Build internal links with `getRelativeLocaleUrl` or `getPostUrl` so they respect the configured base path.
- Check light and dark themes and widths from 360px to desktop for visible UI changes. The header switches to the menu button below the `md` breakpoint.

## Validation matrix

There is no dedicated test suite. The production build is the integration check.

| Change | Required validation |
| --- | --- |
| Posts, pages, data, or config | `npm run build`; confirm `0 errors`, `0 warnings`, `0 hints` and the expected Pagefind page count. |
| Components, layouts, or styles | `npm run build`, then `npm run preview` and review affected pages in light and dark mode at mobile and desktop widths. |
| URLs, slugs, or redirects | Build, then confirm each old URL resolves to a page or redirect in `dist/`. |
| Dependencies | `npm ci && npm run build`; review the lockfile diff and `npm audit` output. |
| Deployment workflow | Validate YAML, then confirm the Actions run and the live site after merge. |
| Any change | `git diff --check` and `git status --short`; verify only intended files changed. |

## Known baseline issues

Remove an item when its underlying issue is fixed.

- `npm audit` reports moderate advisories in build-time dependencies (`fflate` via `satori`, `postcss-selector-parser` via `@tailwindcss/typography`). They do not ship to visitors; the suggested fixes are breaking downgrades or major upgrades.
- `src/content/posts` predates AstroPaper conventions and uses setext (`------`) headings; markdownlint may warn about them. Do not reformat existing posts wholesale.

## Definition of done

A change is complete only when source files were edited, the production build passed cleanly, affected pages were reviewed, existing URLs still resolve, the working-tree diff contains no accidental files, and the handoff states any remaining warning or unverified behaviour.
