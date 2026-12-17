import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const auth = vi.hoisted(() => ({ signInWithPassword: vi.fn(async () => ({ data: { session: {} }, error: null })), signInWithOtp: vi.fn(async () => ({ error: null })) }));
const replace = vi.hoisted(() => vi.fn());
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: true, isDemoMode: false, supabaseUrl: "", supabaseAnonKey: "" }));
vi.mock("@/lib/supabase/client", () => ({ getBrowserSupabase: () => ({ auth }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<typeof import("@/lib/auth")>()), signupOpen: async () => null }));
vi.mock("@/components/stride/stride-provider", () => ({ useStride: () => ({ reload: async () => {} }) }));
import LoginPage from "./page";

describe("login", () => {
  it("email and password first, in one form the phone can save; the link is second", async () => {
    render(<LoginPage />);
    const email = screen.getByLabelText("Correu electrònic");
    const password = screen.getByLabelText("Contrasenya");
    expect(email).toHaveAttribute("autocomplete", "username");
    expect(password).toHaveAttribute("autocomplete", "current-password");
    expect(email.closest("form")).toBe(password.closest("form"));
    const link = screen.getByRole("button", { name: "Entrar amb un enllaç al correu" });
    expect(password.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(/es pot obrir al Safari/)).toBeInTheDocument();
    fireEvent.change(email, { target: { value: "a@example.test" } });
    fireEvent.change(password, { target: { value: "synthetic-1" } });
    fireEvent.submit(email.closest("form")!);
    await waitFor(() => expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: "a@example.test", password: "synthetic-1" }));
    expect(auth.signInWithOtp).not.toHaveBeenCalled();
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  });
});
