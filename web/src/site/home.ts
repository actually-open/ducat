export interface Faq {
  question: string;
  answer: string;
}

/** The front page's questions, kept here so its structured data says the same thing (see prerender.tsx). */
export const FILING: Faq = {
  question: 'Will you file my business taxes?',
  answer: 'Yes. We prepare your business tax return from your books in Ducat. An enrolled tax professional reviews the return and files it for you.',
};

export const QUESTIONS: Faq[] = [
  {
    question: 'What’s free?',
    answer: 'The software. You bring your own AI agent or API key. Connect up to 3 banks, cards or crypto wallets, categorize everything and close the month for $0. Your AI provider may charge separately. Ducat’s own AI, unlimited connections and customer support come with Pro.',
  },
  FILING,
  {
    question: 'Which AI agents work with Ducat?',
    answer: 'Claude, Codex, Muse, Grok Bot, and other agents that support the Model Context Protocol (MCP). You choose what they can access.',
  },
  {
    question: 'Who answers my messages?',
    answer: 'Ducat is an AI accountant. It uses your transactions and reports to answer questions and follow-ups in the same chat.',
  },
  {
    question: 'Can I review changes first?',
    answer: 'Yes. Review every transaction or let Ducat handle routine ones. You set the limit for approvals by text.',
  },
];
