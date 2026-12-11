/** External AI and technology articles shown on the reading list page, newest first. */
export type ExternalArticle = {
  title: string;
  description: string;
  link: string;
};

export const ARTICLES: ExternalArticle[] = [
  {
    title: "Why Amazon is the Latest Tech Giant to Bet Big on AI",
    description:
      "Andy CEO Andy Jassy confirmed on a Q4 2025 earnings call that he expects about US$200bn in CapEx across Amazon in 2026, with the majority focused on AWS.",
    link: "https://aimagazine.com/news/amazon-ceo-andy-jassy-on-ai-investment-2026",
  },
  {
    title: "NVIDIA's Vision for the Next Wave of AI Development",
    description:
      "NVIDIA CEO Jensen Huang tackles concerns about AI replacing software tools and shares the company's vision for advancing the next wave of AI development.",
    link: "https://aimagazine.com/news/jensen-huang-on-next-ai-development-wave",
  },
  {
    title: "Amazon blames human employees for an AI coding agent’s mistake",
    description:
      "Amazon blames human employees for an AI coding agent’s mistake.",
    link: "https://www.theverge.com/ai-artificial-intelligence/882005/amazon-blames-human-employees-for-an-ai-coding-agents-mistake",
  },
  {
    title:
      "OpenAI’s first ChatGPT gadget could be a smart speaker with a camera",
    description:
      "OpenAI’s first ChatGPT gadget could be a smart speaker with a camera.",
    link: "https://www.theverge.com/ai-artificial-intelligence/882077/openai-chatgpt-smart-speaker-camera-glasses-lamp",
  },
  {
    title:
      "Study: AI chatbots provide less-accurate information to vulnerable users",
    description:
      "Research from the MIT Center for Constructive Communication finds leading AI models perform worse for users with lower English proficiency, less formal education, and non-US origins.",
    link: "https://news.mit.edu/2026/study-ai-chatbots-provide-less-accurate-information-vulnerable-users-0219",
  },
  {
    title:
      "Exposing biases, moods, personalities, and abstract concepts hidden in large language models",
    description:
      "A new method developed at MIT could root out vulnerabilities and improve LLM safety and performance.",
    link: "https://news.mit.edu/2026/exposing-biases-moods-personalities-hidden-large-language-models-0219",
  },
  {
    title: "New AI model could cut the costs of developing protein drugs",
    description:
      "MIT researchers used a large language model to optimize the genetic sequences of proteins manufactured by yeast, making production more efficient.",
    link: "https://news.mit.edu/2026/new-ai-model-could-cut-costs-developing-protein-drugs-0216",
  },
];
