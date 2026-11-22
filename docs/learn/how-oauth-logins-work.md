# How do subscription logins work?

An **API key** is a password you paste once. A **subscription login** (Claude Pro/Max, ChatGPT,
GitHub Copilot) works differently: you never give cockpit your password. You log in on the provider's
own page, and the provider hands cockpit a **token** that says "this app may act for this account".
This is OAuth.

## The flow, step by step
```mermaid
sequenceDiagram
  participant You
  participant UI as cockpit window
  participant S as cockpit service
  participant P as Provider
  You->>UI: Add account → Log in
  UI->>S: account_login
  S->>P: start login (packages/llm)
  S-->>UI: login_event: auth_url
  You->>P: open the page, sign in, approve
  P-->>S: code (callback) — or you paste it
  S->>P: exchange code for tokens
  S-->>UI: login_done ✓
```

Some providers (Copilot) use a **device code** instead: the page asks you to type a short code shown
in cockpit. Same idea, no redirect.

## Two tokens
- **Access token:** sent with every model call. Short-lived (minutes to hours).
- **Refresh token:** used only to get a new access token when the old one expires. Long-lived.

`packages/llm` refreshes automatically before a call when the access token is old. If the refresh itself fails
(you logged out elsewhere, the provider revoked it), the account is marked **Needs login** and runs
move to your next account.

## Where the tokens live
In the operating system's credential store (Windows Credential Manager), under the service name
`cockpit`, one entry per account. cockpit's database only stores the account's name, provider and
status. Open *Credential Manager → Windows Credentials* and you can see (and delete) them.

## Several accounts on one provider
Each account has its own token, so cockpit can hold "Personal Max" and "Work Max" side by side. When
one reaches its usage limit, the provider answers with an error such as HTTP 429; cockpit marks that
account **Limited until …** and, in *Use the next one* mode, retries the same call on the next account.
In *Spread evenly* mode, runs take turns from the start.

## The fine print
Providers sell subscriptions for their own apps. Using one from another app may break their terms,
and the account owner carries that risk. An API key never has this problem.
