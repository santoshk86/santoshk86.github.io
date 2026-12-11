import { defineAstroPaperConfig } from "./src/types/config";

export default defineAstroPaperConfig({
  site: {
    url: "https://www.singhsk.com/",
    title: "Santosh Kumar Singh",
    description:
      "Senior Solution Architect and Principal Software Engineer writing practical, production-focused articles on .NET, ASP.NET Core, cloud-native architecture, and AI engineering.",
    author: "Santosh Kumar Singh",
    profile: "https://www.singhsk.com/about/",
    lang: "en",
    timezone: "America/Los_Angeles",
    dir: "ltr",
  },
  posts: {
    perPage: 10,
    perIndex: 5,
  },
  features: {
    lightAndDarkMode: true,
    dynamicOgImage: true,
    showArchives: true,
    showBackButton: true,
    editPost: { enabled: false },
    search: "pagefind",
    toc: true,
  },
  socials: [
    {
      name: "github",
      url: "https://github.com/santoshk86",
      linkTitle: "Santosh Kumar Singh on GitHub",
    },
    {
      name: "linkedin",
      url: "https://www.linkedin.com/in/singhk86/",
      linkTitle: "Santosh Kumar Singh on LinkedIn",
    },
    { name: "facebook", url: "https://www.facebook.com/santosh.singh.9028" },
    {
      name: "mail",
      url: "mailto:openai.singh@gmail.com",
      linkTitle: "Email Santosh Kumar Singh",
    },
    { name: "rss", url: "/feed.xml", linkTitle: "RSS feed" },
  ],
  shareLinks: [
    {
      name: "linkedin",
      url: "https://www.linkedin.com/sharing/share-offsite/?url=",
      linkTitle: "Share this post on LinkedIn",
    },
    { name: "x", url: "https://x.com/intent/post?url=" },
    { name: "facebook", url: "https://www.facebook.com/sharer.php?u=" },
    { name: "mail", url: "mailto:?subject=See%20this%20post&body=" },
  ],
});
