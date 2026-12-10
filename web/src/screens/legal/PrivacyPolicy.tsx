// Copied from Awaken's own legal page (Ducat/web/src/views/consumer/Legal/Privacy.tsx) with the product named Ducat.
// A placeholder until Ducat has its own: what it says about processors and services is Awaken's.
import type { ReactNode } from 'react';

const EMAIL = "team@awaken.tax";
const LAST_UPDATED = "December 3, 2026";

// GDPR Art. 27 / UK GDPR Art. 27 representatives. Leave null until counsel
// has appointed them; the section renders only once both are filled in.
const EU_REPRESENTATIVE: string | null = null;
const UK_REPRESENTATIVE: string | null = null;

type Processor = { name: string; purpose: string; location: string };

const PROCESSORS: Processor[] = [
  {
    name: "Amazon Web Services",
    purpose: "Hosting, databases, file storage",
    location: "United States",
  },
  {
    name: "Google (Firebase, Google Cloud)",
    purpose: "Sign-in and authentication",
    location: "United States",
  },
  {
    name: "Cloudflare",
    purpose: "Network security, bot protection",
    location: "Global",
  },
  {
    name: "Stripe",
    purpose: "Payments and billing",
    location: "United States",
  },
  {
    name: "Plaid",
    purpose: "Connecting bank and brokerage accounts you choose to link",
    location: "United States",
  },
  {
    name: "Intercom",
    purpose: "Customer support chat",
    location: "United States",
  },
  {
    name: "SendGrid (Twilio)",
    purpose: "Sending account, service and marketing emails",
    location: "United States",
  },
  {
    name: "OpenAI and Anthropic",
    purpose:
      "AI features: transaction review and labeling, reading uploaded CSV files, bookkeeping help, support chat summaries",
    location: "United States",
  },
  {
    name: "Sentry and Datadog",
    purpose: "Error monitoring and service reliability",
    location: "United States",
  },
  {
    name: "Segment (Twilio)",
    purpose: "Product analytics about account events",
    location: "United States",
  },
  {
    name: "ipinfo.io, country.is, ipwho.is",
    purpose:
      "Looking up your approximate country from your IP address to show our website in your language",
    location: "United States, Europe",
  },
  {
    name: "Google Tag Manager, Google Analytics, Google Ads",
    purpose:
      "Marketing website analytics and advertising measurement (in the EU, EEA and UK, only if you accept optional cookies)",
    location: "United States",
  },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h2>
        {title}
      </h2>
      {children}
    </>
  );
}

function Bullets({ items }: { items: ReactNode[] }) {
  return (
    <ul>
      {items.map((item, i) => (
        <li key={i}>
          {item}
        </li>
      ))}
    </ul>
  );
}

function EmailLink() {
  return (
    <a href={`mailto:${EMAIL}`} style={{ textDecoration: "underline" }}>
      {EMAIL}
    </a>
  );
}

export function PrivacyPolicy() {
  return (
    <>
      <div>
        <h1>
          Privacy Policy
        </h1>
        <p>
          Last updated: {LAST_UPDATED}
        </p>

        <div className="legal-p">
          This policy explains how Accrue Finance Inc. ("Ducat", "we", "us")
          collects and uses personal data when you use the Ducat website at
          https://tax.ducat.app, the Ducat mobile app, and related services
          (together, "Ducat"). We do not sell your personal data.
        </div>

        <Section title="Who is responsible for your data">
          <div className="legal-p">
            Accrue Finance Inc., a company based in the United States, is the
            controller of your personal data. You can reach us about anything in
            this policy at <EmailLink />.
          </div>
          {EU_REPRESENTATIVE && UK_REPRESENTATIVE ? (
            <div className="legal-p">
              Our representative in the European Union is {EU_REPRESENTATIVE}.
              Our representative in the United Kingdom is {UK_REPRESENTATIVE}.
            </div>
          ) : null}
          <div className="legal-p">
            If you use Ducat through a tax professional or another company that
            set up your account, that professional or company decides how your
            data is used for their services, and we process it on their behalf.
          </div>
        </Section>

        <Section title="What we collect">
          <Bullets
            items={[
              <>
                <strong>Account data:</strong> email address, sign-in details
                (including when you sign in with Google or Coinbase), phone
                number if you add one, and security settings such as two-factor
                authentication and passkeys.
              </>,
              <>
                <strong>Financial data you connect:</strong> wallet addresses,
                exchange and bank connections (including read-only API keys),
                transactions imported from them or uploaded by you, and the
                labels, notes and settings you add.
              </>,
              <>
                <strong>Billing data:</strong> your plan, payments and billing
                address. Card details are collected and stored by Stripe, not by
                us.
              </>,
              <>
                <strong>Support and communications:</strong> messages you send
                us by chat or email, and feedback you give.
              </>,
              <>
                <strong>Technical data:</strong> IP address, device and browser
                type, pages visited, and error logs.
              </>,
              <>
                <strong>Cookie data:</strong> see "Cookies" below.
              </>,
            ]}
          />
          <div className="legal-p">
            We do not ask for special category data such as health, religion or
            political opinions.
          </div>
        </Section>

        <Section title="Why we use it and our legal basis">
          <div className="legal-p">
            If you are in the European Economic Area or the United Kingdom, the
            GDPR requires a legal basis for each use of your data. Ours are:
          </div>
          <Bullets
            items={[
              <>
                <strong>Providing Ducat (performance of a contract):</strong>{" "}
                creating your account, importing and calculating your
                transactions, producing reports, running AI features that review
                and label transactions, taking payment, and answering support
                requests.
              </>,
              <>
                <strong>Legal obligations:</strong> keeping billing and
                accounting records and responding to lawful requests from
                authorities.
              </>,
              <>
                <strong>Legitimate interests:</strong> keeping Ducat secure,
                preventing fraud and abuse, fixing errors, understanding how the
                product is used so we can improve it, and sending you service
                emails and news about Ducat features similar to those you use.
                You can object to any of these (see "Your rights").
              </>,
              <>
                <strong>Consent:</strong> optional analytics and advertising
                cookies on our marketing website for visitors in the EU, EEA and
                UK. You can withdraw consent at any time, which does not affect
                processing that already happened.
              </>,
            ]}
          />
        </Section>

        <Section title="Who we share it with">
          <div className="legal-p">
            We share personal data only with service providers that process it
            on our behalf under written agreements, with professionals or team
            members you invite to your account, with authorities when the law
            requires it, and with a buyer if our business is sold (they must
            follow this policy). Our current service providers are:
          </div>
          <div>
            <table>
              <thead>
                <tr>
                  <th>Provider</th>
                  <th>Purpose</th>
                  <th>Location</th>
                </tr>
              </thead>
              <tbody>
                {PROCESSORS.map((p) => (
                  <tr key={p.name}>
                    <td>{p.name}</td>
                    <td>{p.purpose}</td>
                    <td>{p.location}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        <Section title="International transfers">
          <div className="legal-p">
            Ducat is run from the United States, so your data is stored and
            processed there. When we or our providers transfer personal data out
            of the European Economic Area or the United Kingdom, we rely on the
            European Commission's Standard Contractual Clauses (with the UK
            Addendum for UK data) or on the recipient's certification under the
            EU-U.S. Data Privacy Framework and its UK Extension. You can ask us
            for a copy of the relevant safeguards at <EmailLink />.
          </div>
        </Section>

        <Section title="How long we keep it">
          <Bullets
            items={[
              <>
                <strong>Account and financial data:</strong> while your account
                is open. When you delete your account in Settings, we delete the
                clients you own and their transactions and anonymize your user
                record.
              </>,
              <>
                <strong>Billing records:</strong> for as long as tax and
                accounting law requires, usually seven years.
              </>,
              <>
                <strong>Support conversations:</strong> while your account is
                open and up to three years after your last contact with us.
              </>,
              <>
                <strong>Technical and error logs:</strong> up to 90 days.
              </>,
              <>
                <strong>Email opt-outs:</strong> we keep a hashed copy of your
                address after you unsubscribe so we keep honoring your choice.
              </>,
            ]}
          />
        </Section>

        <Section title="Cookies">
          <div className="legal-p">
            We use cookies and similar storage that are needed to sign you in,
            keep your session secure and remember your settings. These do not
            need your consent.
          </div>
          <div className="legal-p">
            On our marketing website (the pages outside your signed-in account),
            we also load Google Tag Manager, which sets analytics and
            advertising cookies (Google Analytics and Google Ads) so we can
            measure how people find Ducat. If you are in the EU, EEA or UK, we
            ask before loading it. Elsewhere it loads by default, and you can
            turn it off. Everywhere, we do not load it if you decline optional
            cookies or your browser sends a Global Privacy Control signal. You
            can change your choice at any time with "Cookie settings" in the
            footer of our website. We look up your approximate country from your
            IP address to decide which applies. The Ducat app itself does not
            load these tags.
          </div>
        </Section>

        <Section title="Emails">
          <div className="legal-p">
            We send emails about your account, such as sign-in links, receipts
            and reports you request. We may also send news about Ducat. Every
            marketing email has an unsubscribe link, and you can also opt out by
            writing to <EmailLink />.
          </div>
        </Section>

        <Section title="Your rights">
          <div className="legal-p">
            Depending on where you live (including the EEA and UK), you have the
            right to:
          </div>
          <Bullets
            items={[
              "access the personal data we hold about you and get a copy of it;",
              "correct inaccurate data;",
              "have your data deleted;",
              "restrict how we use your data;",
              "receive data you gave us in a portable format;",
              "object to processing based on legitimate interests, and to marketing at any time;",
              "withdraw consent you gave, such as for cookies;",
              "not be subject to a decision with legal or similarly significant effects based solely on automated processing. Ducat does not make such decisions.",
            ]}
          />
          <div className="legal-p">
            You can delete your account yourself in Settings. For any other
            request, including a copy of your data, email <EmailLink /> from the
            address on your account. We reply within one month, and may need to
            confirm your identity first. There is no charge.
          </div>
          <div className="legal-p">
            You can also complain to a data protection authority: in the EEA,
            the authority in the country where you live or work; in the UK, the
            Information Commissioner's Office (ico.org.uk). We would appreciate
            the chance to address your concern first.
          </div>
        </Section>

        <Section title="Security and breaches">
          <div className="legal-p">
            We protect your data with encryption in transit and at rest, access
            controls limited to staff who need it, and regular security reviews.
            No system is perfectly secure. If a personal data breach happens, we
            notify the relevant data protection authority within 72 hours of
            becoming aware of it where the law requires, and we tell affected
            users without undue delay when the breach is likely to put them at
            high risk.
          </div>
        </Section>

        <Section title="Children">
          <div className="legal-p">
            Ducat is not for anyone under 18, and they may not create an
            account. If you believe a child has given us personal data, email{" "}
            <EmailLink /> and we will delete it.
          </div>
        </Section>

        <Section title="Other websites">
          <div className="legal-p">
            Ducat links to other websites and services, such as exchanges and
            block explorers. This policy does not cover them.
          </div>
        </Section>

        <Section title="Changes to this policy">
          <div className="legal-p">
            We post changes on this page and update the date at the top. If a
            change is material, we will tell you by email or in the app before
            it takes effect.
          </div>
        </Section>
      </div>
    </>
  );
}
