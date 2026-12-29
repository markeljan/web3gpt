import type { Metadata } from "next"
import { InfoPage, InfoSection, linkClass, listClass } from "@/components/info-page"

export const metadata: Metadata = {
  alternates: { canonical: "/terms" },
  description:
    "The terms for using Web3GPT: what you are responsible for, what is not allowed, and what we don't promise.",
  title: "Terms of service",
}

export default function TermsPage() {
  return (
    <InfoPage title="Terms of service" updated="December 29, 2026">
      <p>
        These terms apply when you use Web3GPT: the site w3gpt.ai, the public API and W3GPT Connect, which lets your AI
        assistant work with Web3GPT. By using any of them you agree to these terms. Web3GPT is run by{" "}
        <a className={linkClass} href="https://x.com/markeljan" rel="noopener" target="_blank">
          soko.eth
        </a>{" "}
        (&ldquo;we&rdquo;).
      </p>

      <InfoSection title="Check what you deploy">
        <ul className={listClass}>
          <li>
            An AI model writes the code, and it makes mistakes. Read and test a contract before you use it, and have it
            audited before it holds anything of value.
          </li>
          <li>
            A contract that compiles, passes its tests or is verified can still be unsafe. &ldquo;Verified&rdquo; only
            means that the published source matches the bytecode.
          </li>
          <li>
            A deployment can&apos;t be undone. Contracts, transactions and published source code stay public
            permanently.
          </li>
          <li>Anyone can create an agent here. We don&apos;t check the agents that other people make.</li>
          <li>Nothing here is financial, legal or tax advice.</li>
        </ul>
      </InfoSection>

      <InfoSection title="Wallets and costs">
        <ul className={listClass}>
          <li>
            On some networks our wallet deploys for you and pays the network&apos;s fee, within limits. A contract that
            gives rights to its deployer then gives them to our wallet, so name your own address as the owner.
          </li>
          <li>
            When you deploy from your own wallet, you sign the transaction and pay for it. We never ask for your private
            keys or seed phrase, and we can&apos;t reverse a transaction.
          </li>
          <li>
            On Metis, an agent&apos;s creator can ask for a launch fee and receive tips. A smart contract holds them for
            the creator, so we can&apos;t refund them.
          </li>
        </ul>
      </InfoSection>

      <InfoSection title="AI assistants">
        <p>
          An assistant that you connect acts for you, with the permissions you chose. You are responsible for what you
          let it do. You can end a connection at any time on the{" "}
          <a className={linkClass} href="/connect">
            Connect page
          </a>
          .
        </p>
      </InfoSection>

      <InfoSection title="What you may not do">
        <ul className={listClass}>
          <li>Break the law or violate other people&apos;s rights.</li>
          <li>
            Make contracts that are meant to deceive people or to take what is theirs, or attack systems that you have
            no permission to test.
          </li>
          <li>Get around our limits, overload Web3GPT, or try to reach other people&apos;s data.</li>
        </ul>
        <p>We can block accounts, addresses and connections that do any of this.</p>
      </InfoSection>

      <InfoSection title="Your code and content">
        <p>
          We claim no rights to what you enter or to the code you get. You let us store, process and publish it where
          that is needed for what you ask, as the{" "}
          <a className={linkClass} href="/privacy">
            privacy policy
          </a>{" "}
          describes. Use only code that you have the right to use. Packages that a contract imports have licenses of
          their own. Web3GPT&apos;s own code is open source under the MIT license.
        </p>
      </InfoSection>

      <InfoSection title="Other services">
        <p>
          Web3GPT relies on services that we don&apos;t control, such as GitHub, OpenAI, blockchain networks, IPFS and
          block explorers. Where you use them, their own terms apply.
        </p>
      </InfoSection>

      <InfoSection title="No warranty, limited liability">
        <p>
          Web3GPT comes as it is, and you use it at your own risk. As far as the law allows, we give no warranty and are
          not liable for losses that come from using it, such as lost tokens, failed deployments, faulty contracts or
          lost profits. Rights that the law gives you and that can&apos;t be waived stay yours.
        </p>
      </InfoSection>

      <InfoSection title="Changes">
        <p>
          We can change, limit or end Web3GPT or parts of it at any time. We can also change these terms. The date at
          the top then changes, and the new terms apply to what you do here from then on.
        </p>
      </InfoSection>

      <InfoSection title="Contact">
        <p>
          Questions about these terms? See the{" "}
          <a className={linkClass} href="/contact">
            contact page
          </a>
          .
        </p>
      </InfoSection>
    </InfoPage>
  )
}
