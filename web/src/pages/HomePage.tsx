import {
  Box,
  Chip,
  Paper,
  Stack,
  Typography,
} from "@mui/material";

export function HomePage() {
  return (
    <Stack spacing={3} maxWidth={720}>
      <Box>
        <Chip label="Foundation" color="primary" size="small" sx={{ mb: 2 }} />
        <Typography variant="h3" component="h2" fontWeight={750} gutterBottom>
          Budgeting, with a clear start.
        </Typography>
        <Typography color="text.secondary" variant="body1">
          The OpenBudget application shell is running. Account management,
          records, categories, and charts will arrive in later milestones.
        </Typography>
      </Box>
      <Paper variant="outlined" sx={{ p: 3 }}>
        <Typography variant="h6" gutterBottom>
          Service status
        </Typography>
        <Typography color="text.secondary">
          The web shell is ready. The API health endpoints are available at
          <code> /health/live </code> and <code> /health/ready </code>.
        </Typography>
      </Paper>
    </Stack>
  );
}
