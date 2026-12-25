"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/context/Auth";
import { fetchRequest } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Campaign, RecipientVariableItem } from "@/types/campaign";
import { StatsCards } from "./components/StatsCards";
import { CampaignComposer } from "./components/CampaignComposer";
import { CampaignHistory } from "./components/CampaignHistory";
import { CampaignSimulator } from "./components/CampaignSimulator";

export default function Dashboard() {
  const { user, refreshUser } = useAuth();
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [loading, setLoading] = useState(true);

  // Form states
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [recipientInput, setRecipientInput] = useState("");
  const [senderEmail, setSenderEmail] = useState("");

  // Recipient Variables & Data Items state
  const [variables, setVariables] = useState<string[]>([
    "name",
    "company",
    "position",
  ]);
  const [recipientItems, setRecipientItems] = useState<RecipientVariableItem[]>(
    [],
  );

  // Selected campaign state for editing drafts/campaigns in-place
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(
    null,
  );

  // Temporary PDFs (not saved to DB) & optional scheduled send time
  const [pdfFiles, setPdfFiles] = useState<File[]>([]);
  const [scheduledAt, setScheduledAt] = useState("");

  // Active background campaign state
  const [activeCampaignId, setActiveCampaignId] = useState<string | null>(null);
  const [activeCampaignStatus, setActiveCampaignStatus] = useState<string>("sending");

  // Simulation/Overlay states
  const [isSimulating, setIsSimulating] = useState(false);
  const [simulationProgress, setSimulationProgress] = useState(0);
  const [simulationLogs, setSimulationLogs] = useState<string[]>([]);
  const [simulationStats, setSimulationStats] = useState({
    sent: 0,
    failed: 0,
    total: 0,
  });

  // Saving state
  const [isSaving, setIsSaving] = useState(false);

  // Fetch campaigns
  const fetchCampaigns = async () => {
    try {
      refreshUser();
      const res = await fetchRequest("campaigns");
      if (!res.ok) throw new Error("Failed to fetch campaigns");
      const data = await res.json();
      setCampaigns(data);

      // Check if there is an active running campaign
      const active = data.find((c: Campaign) => c.status === "sending");
      if (active) {
        setActiveCampaignId(active.id);
        setActiveCampaignStatus(active.status);
      }
    } catch (error) {
      console.error(error);
      toast.error("Could not load recent campaigns");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (user?.userId) {
      const setEmail = () => {
        setSenderEmail(user.email);
        fetchCampaigns();
      };
      setEmail();
    }
  }, [user?.userId]);

  // Polling for active campaign progress
  useEffect(() => {
    if (!activeCampaignId) return;

    const pollInterval = setInterval(async () => {
      try {
        const res = await fetchRequest(`campaigns?id=${activeCampaignId}`);
        if (!res.ok) throw new Error("Failed to fetch status");
        const data = await res.json();

        const logLines = data.logs ? data.logs.split("\n") : [];
        const failedCount = logLines.filter((line: string) =>
          line.startsWith("[Failed]"),
        ).length;
        const processed = data.sentCount + failedCount;
        const progress =
          data.totalCount > 0
            ? Math.round((processed / data.totalCount) * 100)
            : 0;

        setSimulationProgress(Math.min(progress, 100));
        setSimulationStats({
          sent: data.sentCount,
          failed: failedCount,
          total: data.totalCount,
        });
        setSimulationLogs(logLines);
        setActiveCampaignStatus(data.status);

        if (
          data.status === "completed" ||
          data.status === "failed" ||
          data.status === "cancelled"
        ) {
          clearInterval(pollInterval);
          setActiveCampaignId(null);
          toast.success(
            `Campaign "${data.subject}" execution finished: ${data.status}`,
          );
          fetchCampaigns();
          refreshUser();
        } else if (data.status === "paused") {
          clearInterval(pollInterval);
          fetchCampaigns();
        }
      } catch (error) {
        console.error("Status polling error:", error);
      }
    }, 1500);

    return () => clearInterval(pollInterval);
  }, [activeCampaignId]);

  // Aggregate stats
  const totalEmailsSent = campaigns.reduce((acc, c) => acc + c.sentCount, 0);
  const totalCampaigns = campaigns.length;

  const handleClearSelection = () => {
    setSelectedCampaignId(null);
    setSubject("");
    setBody("");
    setRecipientInput("");
    setRecipientItems([]);
    setPdfFiles([]);
    setScheduledAt("");
  };

  const handleControlCampaign = async (
    campaignId: string,
    action: "pause" | "resume" | "cancel",
  ) => {
    try {
      const res = await fetchRequest("campaigns/control", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campaignId, action }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || `Failed to ${action} campaign`);
      }

      toast.success(data.message || `Campaign ${action}d`);
      if (action === "resume") {
        setActiveCampaignId(campaignId);
        setActiveCampaignStatus("sending");
        setIsSimulating(true);
      } else if (action === "pause") {
        if (activeCampaignId === campaignId) {
          setActiveCampaignStatus("paused");
        }
      } else if (action === "cancel") {
        if (activeCampaignId === campaignId) {
          setActiveCampaignStatus("cancelled");
          setActiveCampaignId(null);
        }
      }
      await fetchCampaigns();
    } catch (error) {
      console.error(error);
      toast.error((error as Error).message || `Could not ${action} campaign.`);
    }
  };

  const handleLaunchCampaign = async () => {
    const isFutureSchedule =
      !!scheduledAt && new Date(scheduledAt).getTime() > Date.now() + 5000;

    if (activeCampaignId && !isFutureSchedule) {
      toast.error(
        "A campaign is already running. Pause/cancel it or schedule this campaign for later.",
      );
      return;
    }

    if (!subject.trim() || !body.trim()) {
      toast.error("Please fill in subject and body to launch");
      return;
    }

    // Prepare recipient items list
    let targetRecipients: RecipientVariableItem[] = [];

    if (recipientItems.length > 0) {
      targetRecipients = recipientItems.filter(
        (r) => r.email && r.email.includes("@"),
      );
    } else {
      const parsedEmails = recipientInput
        .split(/[\n,;]+/)
        .map((email) => email.trim())
        .filter((email) => email.length > 0 && email.includes("@"));

      targetRecipients = parsedEmails.map((email) => ({
        email,
        variables: {},
      }));
    }

    if (targetRecipients.length === 0) {
      toast.error("Please enter at least one valid recipient email address.");
      return;
    }

    if (!isFutureSchedule) {
      setSimulationProgress(0);
      setSimulationLogs(["[System] Queuing persistent campaign..."]);
      setSimulationStats({ sent: 0, failed: 0, total: targetRecipients.length });
      setActiveCampaignStatus("sending");
      setIsSimulating(true);
    }

    try {
      const formData = new FormData();
      if (selectedCampaignId) formData.append("id", selectedCampaignId);
      formData.append("subject", subject);
      formData.append("body", body);
      formData.append("recipients", recipientInput);
      formData.append("recipientData", JSON.stringify(targetRecipients));
      if (scheduledAt) {
        formData.append("scheduledAt", new Date(scheduledAt).toISOString());
      }
      for (const file of pdfFiles) {
        formData.append("pdfs", file);
      }

      const res = await fetchRequest("campaigns/send", {
        method: "POST",
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || "Failed to launch campaign");
      }

      if (data.status === "scheduled") {
        toast.success(
          `Campaign scheduled for ${new Date(data.scheduledAt).toLocaleString()}!`,
        );
        await fetchCampaigns();
      } else {
        toast.success("Campaign queued in persistent background worker!");
        setActiveCampaignId(data.campaignId);
        setActiveCampaignStatus("sending");
      }

      handleClearSelection();
    } catch (error) {
      console.error(error);
      toast.error((error as Error).message || "Could not launch campaign.");
      setIsSimulating(false);
    }
  };

  const handleSaveCampaign = async () => {
    if (activeCampaignId) {
      toast.error(
        "A campaign is already running. Please wait for it to complete.",
      );
      return;
    }

    if (!subject.trim() || !body.trim()) {
      toast.error("Please fill in subject and body to save draft");
      return;
    }

    let targetRecipients: RecipientVariableItem[] = [];
    if (recipientItems.length > 0) {
      targetRecipients = recipientItems.filter(
        (r) => r.email && r.email.includes("@"),
      );
    } else {
      const parsedEmails = recipientInput
        .split(/[\n,;]+/)
        .map((email) => email.trim())
        .filter((email) => email.length > 0 && email.includes("@"));

      targetRecipients = parsedEmails.map((email) => ({
        email,
        variables: {},
      }));
    }

    if (targetRecipients.length === 0) {
      toast.error("Please enter at least one valid recipient email address.");
      return;
    }

    setIsSaving(true);
    try {
      const isUpdate = !!selectedCampaignId;
      const res = await fetchRequest("campaigns", {
        method: isUpdate ? "PUT" : "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...(isUpdate && { id: selectedCampaignId }),
          subject,
          body,
          recipients: JSON.stringify(targetRecipients),
          status: "draft",
          sentCount: 0,
          totalCount: targetRecipients.length,
        }),
      });

      if (!res.ok) throw new Error();

      toast.success(
        isUpdate
          ? "Campaign draft updated successfully!"
          : "Campaign draft saved successfully!",
      );

      handleClearSelection();
      await fetchCampaigns();
    } catch (error) {
      console.error(error);
      toast.error("Failed to save campaign draft.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleSelectCampaign = (campaign: Campaign) => {
    if (campaign.status === "sending") {
      setActiveCampaignId(campaign.id);
      setIsSimulating(true);
      return;
    }

    setSelectedCampaignId(campaign.id);
    setSubject(campaign.subject);
    setBody(campaign.body);

    // Try parsing JSON recipient array with custom variables
    try {
      const parsed = JSON.parse(campaign.recipients);
      if (
        Array.isArray(parsed) &&
        parsed.length > 0 &&
        typeof parsed[0] === "object"
      ) {
        setRecipientItems(parsed);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const emailsStr = parsed.map((i: any) => i.email || "").join("\n");
        setRecipientInput(emailsStr);

        // Extract all variable keys
        const keysSet = new Set<string>(variables);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        parsed.forEach((item: any) => {
          if (item.variables) {
            Object.keys(item.variables).forEach((k) => keysSet.add(k));
          }
        });
        setVariables(Array.from(keysSet));
      } else {
        setRecipientItems([]);
        setRecipientInput(campaign.recipients.split(", ").join("\n"));
      }
    } catch {
      setRecipientItems([]);
      setRecipientInput(campaign.recipients.split(", ").join("\n"));
    }

    toast.success(`Loaded campaign: "${campaign.subject}" into composer.`);
  };

  const handleDeleteCampaign = async (id: string) => {
    if (activeCampaignId === id) {
      toast.error("Cannot delete a campaign while it is actively sending.");
      return;
    }

    if (!confirm("Are you sure you want to delete this campaign?")) {
      return;
    }

    try {
      const res = await fetchRequest(`campaigns?id=${id}`, {
        method: "DELETE",
      });

      if (!res.ok) throw new Error("Failed to delete campaign");

      toast.success("Campaign deleted successfully.");

      // Reset selected states if deleted campaign was active
      if (selectedCampaignId === id) {
        handleClearSelection();
      }

      await fetchCampaigns();
    } catch (error) {
      console.error(error);
      toast.error("Could not delete campaign.");
    }
  };

  return (
    <div className="space-y-8 pb-12 relative">
      {/* Decorative background glows */}
      <div className="absolute -top-25 left-1/3 w-75 h-75 rounded-full bg-violet-600/10 blur-[120px] pointer-events-none" />
      <div className="absolute top-50 right-10 w-62.5 h-62.5 rounded-full bg-blue-600/5 blur-[100px] pointer-events-none" />

      {/* Welcome & Stats Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-zinc-800/80 pb-5">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-white flex items-center gap-2.5">
            Welcome back,{" "}
            <span className="bg-linear-to-r from-violet-400 to-fuchsia-400 bg-clip-text text-transparent">
              {user?.name || "User"}
            </span>
          </h1>
          <p className="text-sm text-zinc-400 mt-1">
            Monitor email volume, dispatch bulk campaigns, and inspect routing
            diagnostics.
          </p>
        </div>
        <Button
          onClick={fetchCampaigns}
          variant="outline"
          size="sm"
          className="gap-2 border-zinc-800 bg-zinc-900/60 hover:bg-zinc-800 text-zinc-300 hover:text-white cursor-pointer transition-all duration-300"
        >
          <RefreshCw className="h-4 w-4" />
          Refresh Stats
        </Button>
      </div>

      {/* Grid Stats Component */}
      <StatsCards
        totalEmailsSent={totalEmailsSent}
        totalCampaigns={totalCampaigns}
        emailsSentToday={user?.emailsSentToday || 0}
        dailyQuotaLimit={user?.dailyQuotaLimit || 500}
        remainingQuota={user?.remainingQuota ?? 500}
      />

      {activeCampaignId && (
        <div className="bg-violet-900/15 border border-violet-850 p-4 rounded-xl flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-violet-300 text-sm">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-violet-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-violet-500"></span>
            </span>
            <span>A campaign is actively dispatching in the background.</span>
          </div>
          <Button
            size="sm"
            onClick={() => setIsSimulating(true)}
            className="bg-violet-600 hover:bg-violet-500 text-white font-semibold rounded-lg"
          >
            Open Progress Console
          </Button>
        </div>
      )}

      <div className="grid gap-8 lg:grid-cols-3">
        {/* Bulk Mail Composer Component */}
        <div className="lg:col-span-2 space-y-6">
          <CampaignComposer
            subject={subject}
            setSubject={setSubject}
            body={body}
            setBody={setBody}
            recipientInput={recipientInput}
            setRecipientInput={setRecipientInput}
            variables={variables}
            setVariables={setVariables}
            recipientItems={recipientItems}
            setRecipientItems={setRecipientItems}
            googleConnected={!!user?.googleConnected}
            googleEmail={user?.googleEmail || null}
            remainingQuota={user?.remainingQuota ?? 500}
            dailyQuotaLimit={user?.dailyQuotaLimit || 500}
            selectedCampaignId={selectedCampaignId}
            handleClearSelection={handleClearSelection}
            handleSaveCampaign={handleSaveCampaign}
            handleLaunchCampaign={handleLaunchCampaign}
            isSaving={isSaving || activeCampaignId !== null}
            pdfFiles={pdfFiles}
            setPdfFiles={setPdfFiles}
            scheduledAt={scheduledAt}
            setScheduledAt={setScheduledAt}
          />
        </div>

        {/* Campaign History Log Component */}
        <div className="lg:col-span-1">
          <CampaignHistory
            campaigns={campaigns}
            loading={loading}
            selectedCampaignId={selectedCampaignId}
            handleSelectCampaign={handleSelectCampaign}
            handleDeleteCampaign={handleDeleteCampaign}
            handleControlCampaign={handleControlCampaign}
          />
        </div>
      </div>

      {/* Interactive Campaign Progress Simulator Overlay */}
      {isSimulating && (
        <CampaignSimulator
          setIsSimulating={setIsSimulating}
          simulationProgress={simulationProgress}
          simulationLogs={simulationLogs}
          simulationStats={simulationStats}
          activeCampaignId={activeCampaignId}
          activeCampaignStatus={activeCampaignStatus}
          handleControlCampaign={handleControlCampaign}
        />
      )}
    </div>
  );
}
