import AccountBalanceWalletOutlinedIcon from "@mui/icons-material/AccountBalanceWalletOutlined";
import {
  AppBar,
  Box,
  Container,
  Toolbar,
  Typography,
} from "@mui/material";
import { Outlet } from "react-router-dom";

export function AppLayout() {
  return (
    <Box sx={{ minHeight: "100vh", background: "background.default" }}>
      <AppBar
        position="sticky"
        color="transparent"
        elevation={0}
        sx={{ borderBottom: 1, borderColor: "divider", backdropFilter: "blur(12px)" }}
      >
        <Toolbar>
          <AccountBalanceWalletOutlinedIcon color="primary" sx={{ mr: 1.25 }} />
          <Typography variant="h6" component="h1" fontWeight={700}>
            OpenBudget
          </Typography>
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ ml: 1.5, mt: 0.35 }}
          >
            0.1.0-dev
          </Typography>
        </Toolbar>
      </AppBar>
      <Container component="main" maxWidth="lg" sx={{ py: { xs: 5, sm: 8 } }}>
        <Outlet />
      </Container>
    </Box>
  );
}
