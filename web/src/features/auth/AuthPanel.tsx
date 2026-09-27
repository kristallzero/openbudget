import { zodResolver } from "@hookform/resolvers/zod";
import { Button, Chip, Paper, Stack, TextField, Typography } from "@mui/material";
import { useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { authenticate } from "../../api/client";
import type { Account } from "../../api/client";

const credentialsSchema = z.object({
  email: z.email("Enter a valid email address."),
  password: z.string().min(8, "Use at least 8 characters.").max(128).regex(/[A-Za-z]/, "Include a letter.").regex(/[0-9]/, "Include a digit."),
});

type Credentials = z.infer<typeof credentialsSchema>;

export function AuthPanel({ onAuthenticated }: { onAuthenticated: (account: Account) => void }) {
  const form = useForm<Credentials>({ resolver: zodResolver(credentialsSchema), defaultValues: { email: "", password: "" } });
  const authentication = useMutation({
    mutationFn: ({ mode, values }: { mode: "login" | "register"; values: Credentials }) => authenticate(mode, values),
    onSuccess: onAuthenticated,
  });
  const submit = (mode: "login" | "register") => form.handleSubmit((values) => authentication.mutate({ mode, values }));

  return (
    <Stack spacing={3} maxWidth={480}>
      <div><Chip label="0.1.0" color="primary" /><Typography variant="h3" mt={2}>OpenBudget</Typography><Typography color="text.secondary">Sign in or create your account.</Typography></div>
      <Paper component="form" onSubmit={submit("login")} sx={{ p: 3 }} noValidate>
        <Stack spacing={2}>
          <TextField label="Email" type="email" autoComplete="email" error={Boolean(form.formState.errors.email)} helperText={form.formState.errors.email?.message} {...form.register("email")} />
          <TextField label="Password" type="password" autoComplete="current-password" error={Boolean(form.formState.errors.password)} helperText={form.formState.errors.password?.message ?? "8–128 characters with letters and digits."} {...form.register("password")} />
          {authentication.error && <Typography role="alert" color="error">{authentication.error.message}</Typography>}
          <Button variant="contained" type="submit" disabled={authentication.isPending}>Log in</Button>
          <Button type="button" onClick={submit("register")} disabled={authentication.isPending}>Create account</Button>
        </Stack>
      </Paper>
    </Stack>
  );
}
