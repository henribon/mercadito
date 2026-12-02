import nodemailer from "nodemailer";

/**
 * Transporte SMTP falso. O modulo de e-mail chama nodemailer.createTransport na
 * primeira vez e guarda o resultado; trocamos a funcao antes disso e anotamos
 * tudo que seria enviado. Quem usa precisa definir SMTP_* antes de chamar o app.
 */

export type SentMail = {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
};

export const sentMail: SentMail[] = [];

let failures: Error[] = [];

/** A proxima chamada a sendMail falha com este erro. */
export function failNextSend(error: Error): void {
  failures.push(error);
}

export function resetMailer(): void {
  sentMail.length = 0;
  failures = [];
}

const originalCreateTransport = nodemailer.createTransport;

export function installFakeSmtp(): () => void {
  (nodemailer as unknown as { createTransport: unknown }).createTransport = () => ({
    sendMail: async (message: SentMail) => {
      const failure = failures.shift();
      if (failure) throw failure;
      sentMail.push(message);
      return { messageId: "teste" };
    },
  });

  return () => {
    (nodemailer as unknown as { createTransport: unknown }).createTransport =
      originalCreateTransport;
  };
}

/** Variaveis que ligam o SMTP falso. */
export const SMTP_ENV = {
  SMTP_HOST: "smtp.exemplo.test",
  SMTP_USER: "conta@exemplo.test",
  SMTP_PASS: "senha-de-app",
};
