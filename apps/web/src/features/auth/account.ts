import { createContext, use } from "react";
import type { Account } from "@/features/auth/auth-client";

export const AccountContext = createContext<Account | null>(null);

export function useAccount(): Account {
  const account = use(AccountContext);
  if (!account) throw new Error("useAccount() outside <RequireAuth>");
  return account;
}

export function safeNext(next: string | null) {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

export function formField(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}
