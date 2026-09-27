import CategoryOutlinedIcon from "@mui/icons-material/CategoryOutlined";
import InsightsOutlinedIcon from "@mui/icons-material/InsightsOutlined";
import ReceiptLongOutlinedIcon from "@mui/icons-material/ReceiptLongOutlined";
import SettingsOutlinedIcon from "@mui/icons-material/SettingsOutlined";
import { Alert, Box, Button, CircularProgress, Paper, Stack, Tab, Tabs, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useLocation } from "react-router-dom";

import { getBreakdown, getTimeSeries, listCategories, listRecords, logout } from "../../api/client";
import type { Account, RecordType } from "../../api/client";
import { AccountSettings } from "../account/AccountSettings";
import { AnalyticsPanel } from "./AnalyticsPanel";
import { CategoryManager } from "./CategoryManager";
import { RecordManager } from "./RecordManager";
import { maxCategoryLevel } from "./helpers";

type Section = "records" | "categories" | "dashboard" | "settings";

const sectionDetails: Record<Section, { title: string; description: string }> = {
  records: { title: "Records", description: "Add and review your income and expenses." },
  categories: { title: "Categories", description: "Organize income and expense categories." },
  dashboard: { title: "Dashboard", description: "See category totals and monthly activity." },
  settings: { title: "Settings", description: "Manage your account details." },
};

const navTabSx = {
  minWidth: "max-content",
  px: { xs: 1, sm: 2 },
  fontSize: { xs: "0.72rem", sm: "0.875rem" },
  whiteSpace: "nowrap",
};

export function BudgetDashboard({ account, onAccountChange, onSignedOut }: { account: Account; onAccountChange: (account: Account) => void; onSignedOut: () => void }) {
  const location = useLocation();
  const section: Section = location.pathname === "/categories" ? "categories"
    : location.pathname === "/dashboard" ? "dashboard"
    : location.pathname === "/settings" ? "settings" : "records";
  const [recordType, setRecordType] = useState<RecordType>("expense");
  const [categoryLevel, setCategoryLevel] = useState(1);
  const queryClient = useQueryClient();
  const needsCategories = section === "records" || section === "categories" || section === "dashboard";
  const categories = useQuery({ queryKey: ["categories", recordType], queryFn: () => listCategories(recordType), enabled: needsCategories });
  const records = useQuery({ queryKey: ["records", recordType], queryFn: () => listRecords(recordType), enabled: section === "records" });
  const maxLevel = maxCategoryLevel(categories.data ?? []);
  const activeLevel = Math.min(categoryLevel, maxLevel);
  const breakdown = useQuery({ queryKey: ["breakdown", recordType, activeLevel], queryFn: () => getBreakdown(recordType, activeLevel), enabled: section === "dashboard" });
  const series = useQuery({ queryKey: ["series"], queryFn: getTimeSeries, enabled: section === "dashboard" });
  const signOut = useMutation({
    mutationFn: logout,
    onSuccess: () => {
      queryClient.clear();
      onSignedOut();
    },
  });
  const queryError = section === "records" ? categories.error ?? records.error
    : section === "categories" ? categories.error
    : section === "dashboard" ? categories.error ?? breakdown.error ?? series.error : null;
  const loading = section === "records" ? categories.isPending || records.isPending
    : section === "categories" ? categories.isPending
    : section === "dashboard" ? categories.isPending || breakdown.isPending || series.isPending : false;

  return (
    <Stack spacing={3}>
      <Stack direction={{ xs: "column", sm: "row" }} justifyContent="space-between" alignItems={{ sm: "center" }} spacing={2}>
        <Box>
          <Typography variant="h3" sx={{ fontSize: { xs: "2rem", sm: "3rem" } }}>Your budget</Typography>
          <Typography color="text.secondary">{account.email}</Typography>
        </Box>
        <Button onClick={() => signOut.mutate()} disabled={signOut.isPending} sx={{ alignSelf: { xs: "flex-start", sm: "center" } }}>Log out</Button>
      </Stack>

      <Paper variant="outlined" sx={{ overflow: "hidden" }}>
        <Tabs value={section} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile aria-label="Budget sections" sx={{ "& .MuiTabs-scrollButtons.Mui-disabled": { display: "none" } }}>
          <Tab value="records" label="Records" icon={<ReceiptLongOutlinedIcon />} iconPosition="start" component={Link} to="/records" sx={navTabSx} />
          <Tab value="categories" label="Categories" icon={<CategoryOutlinedIcon />} iconPosition="start" component={Link} to="/categories" sx={navTabSx} />
          <Tab value="dashboard" label="Dashboard" icon={<InsightsOutlinedIcon />} iconPosition="start" component={Link} to="/dashboard" sx={navTabSx} />
          <Tab value="settings" label="Settings" icon={<SettingsOutlinedIcon />} iconPosition="start" component={Link} to="/settings" sx={navTabSx} />
        </Tabs>
      </Paper>

      <Stack direction={{ xs: "column", sm: "row" }} justifyContent="space-between" alignItems={{ sm: "center" }} spacing={2}>
        <Box>
          <Typography variant="h4" sx={{ fontSize: { xs: "1.5rem", sm: "2rem" } }}>{sectionDetails[section].title}</Typography>
          <Typography color="text.secondary">{sectionDetails[section].description}</Typography>
        </Box>
        {section !== "settings" && (
          <ToggleButtonGroup exclusive size="small" color="primary" value={recordType} onChange={(_, value: RecordType | null) => { if (value) { setRecordType(value); setCategoryLevel(1); } }} aria-label="Record type">
            <ToggleButton value="expense" aria-label="Expenses">Expenses</ToggleButton>
            <ToggleButton value="income" aria-label="Income">Income</ToggleButton>
          </ToggleButtonGroup>
        )}
      </Stack>

      {queryError && <Alert severity="error">{queryError.message}</Alert>}
      {signOut.error && <Alert severity="error">{signOut.error.message}</Alert>}
      {loading && !queryError && <Stack alignItems="center" py={6}><CircularProgress aria-label="Loading budget data" /></Stack>}
      {section === "records" && <Box sx={{ display: loading && !queryError ? "none" : "block" }}><RecordManager categories={categories.data ?? []} records={records.data?.items ?? []} recordType={recordType} /></Box>}
      {section === "categories" && <Box sx={{ display: loading && !queryError ? "none" : "block" }}><CategoryManager categories={categories.data ?? []} recordType={recordType} /></Box>}
      {!loading && section === "dashboard" && <AnalyticsPanel breakdown={breakdown.data} series={series.data} categoryLevel={activeLevel} maxCategoryLevel={maxLevel} onCategoryLevelChange={setCategoryLevel} />}
      {section === "settings" && <AccountSettings account={account} onAccountChange={onAccountChange} />}
    </Stack>
  );
}
