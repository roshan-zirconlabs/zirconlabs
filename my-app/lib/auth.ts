import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { prisma } from "./prisma";

declare module "next-auth" {
  interface Session {
    user: { id: string; email?: string | null; name?: string | null; image?: string | null };
    /** When the user last signed in with Google (ms). Withdrawals require a recent one. */
    authTime?: number;
  }
}

// Email alone is not proof of identity. Accounts here own trading wallets.
// Google is the only provider and signIn below additionally requires its
// verified-email claim. Accounts are never linked by email.
export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: PrismaAdapter(prisma),
  providers: process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
    ? [Google({
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    })]
    : [],
  secret: process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET,
  session: { strategy: "jwt" },
  callbacks: {
    signIn({ account, profile }) {
      return account?.provider === "google" && profile?.email_verified === true;
    },
    async jwt({ token, user }) {
      if (user) { token.userId = user.id; token.authVersion = 2; token.authTime = Date.now(); }
      return token.authVersion === 2 ? token : null;
    },
    async session({ session, token }) {
      // Legacy email-only sessions must not retain access after this upgrade.
      session.user.id = typeof token.userId === "string" ? token.userId : "";
      session.authTime = typeof token.authTime === "number" ? token.authTime : undefined;
      return session;
    },
  },
  pages: { signIn: "/auth/sign-in", error: "/auth/sign-in" },
});
