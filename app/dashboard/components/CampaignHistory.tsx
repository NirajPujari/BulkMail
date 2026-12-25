import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  History,
  Loader2,
  Mail,
  Trash2,
  Check,
  Pause,
  Play,
  Ban,
  CalendarClock,
  AlertCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { CampaignHistoryProps } from "@/types/campaign";

function renderStatusBadge(status: string) {
  switch (status) {
    case "draft":
      return (
        <span className="flex items-center gap-1 text-[10px] font-bold bg-zinc-800 text-zinc-400 px-2 py-0.5 rounded-full border border-zinc-700">
          Draft
        </span>
      );
    case "scheduled":
      return (
        <span className="flex items-center gap-1 text-[10px] font-bold bg-blue-500/10 text-blue-400 px-2 py-0.5 rounded-full border border-blue-500/20">
          <CalendarClock className="h-2.5 w-2.5" />
          Scheduled
        </span>
      );
    case "sending":
      return (
        <span className="flex items-center gap-1 text-[10px] font-bold bg-violet-500/15 text-violet-300 px-2 py-0.5 rounded-full border border-violet-500/30">
          <Loader2 className="h-2.5 w-2.5 animate-spin" />
          Sending
        </span>
      );
    case "paused":
      return (
        <span className="flex items-center gap-1 text-[10px] font-bold bg-amber-500/10 text-amber-400 px-2 py-0.5 rounded-full border border-amber-500/20">
          <Pause className="h-2.5 w-2.5" />
          Paused
        </span>
      );
    case "cancelled":
      return (
        <span className="flex items-center gap-1 text-[10px] font-bold bg-zinc-800 text-zinc-400 px-2 py-0.5 rounded-full border border-zinc-700">
          <Ban className="h-2.5 w-2.5" />
          Cancelled
        </span>
      );
    case "failed":
      return (
        <span className="flex items-center gap-1 text-[10px] font-bold bg-rose-500/10 text-rose-400 px-2 py-0.5 rounded-full border border-rose-500/20">
          <AlertCircle className="h-2.5 w-2.5" />
          Failed
        </span>
      );
    case "completed":
    default:
      return (
        <span className="flex items-center gap-1 text-[10px] font-bold bg-emerald-500/10 text-emerald-400 px-2 py-0.5 rounded-full border border-emerald-500/20">
          <Check className="h-2.5 w-2.5" />
          Success
        </span>
      );
  }
}

export function CampaignHistory({
  campaigns,
  loading,
  selectedCampaignId,
  handleSelectCampaign,
  handleDeleteCampaign,
  handleControlCampaign,
}: CampaignHistoryProps) {
  return (
    <Card className="h-full bg-zinc-900/30 backdrop-blur-md border-zinc-800/80 shadow-2xl hover:border-zinc-800 transition-all duration-300 flex flex-col">
      <CardHeader className="pb-3 border-b border-zinc-850">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-zinc-800 text-zinc-400 rounded-lg">
            <History className="h-5 w-5" />
          </div>
          <CardTitle className="text-lg font-bold text-white">
            Campaign History
          </CardTitle>
        </div>
        <CardDescription className="text-zinc-500">
          Recently executed campaigns. Click to load details.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-6 flex-1 flex flex-col justify-start">
        {loading ? (
          <div className="flex h-48 items-center justify-center flex-1">
            <Loader2 className="h-8 w-8 text-violet-500 animate-spin" />
          </div>
        ) : campaigns.length === 0 ? (
          <div className="flex flex-col items-center justify-center text-center p-8 h-48 text-zinc-500 border border-dashed rounded-lg border-zinc-800/80 flex-1">
            <Mail className="h-8 w-8 mb-2.5 stroke-1 text-zinc-600" />
            <p className="text-sm font-medium">No campaigns sent yet.</p>
            <p className="text-sm text-zinc-500 mt-1">
              Draft your first campaign on the left.
            </p>
          </div>
        ) : (
          <div className="space-y-4 max-h-125 overflow-y-auto pr-1 flex-1">
            {campaigns.map((campaign) => (
              <div
                key={campaign.id}
                onClick={() => handleSelectCampaign(campaign)}
                className={cn(
                  "p-4 border rounded-xl relative group cursor-pointer transition-all duration-300 space-y-2.5",
                  selectedCampaignId === campaign.id
                    ? "border-violet-500 bg-violet-600/10 shadow-[0_0_15px_rgba(139,92,246,0.15)]"
                    : "border-zinc-800 bg-zinc-900/20 hover:bg-zinc-900/40 hover:border-zinc-700/60 hover:scale-[1.01] active:scale-[0.99]",
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <h4
                    className={cn(
                      "font-bold text-sm line-clamp-1 transition-colors",
                      selectedCampaignId === campaign.id
                        ? "text-violet-300"
                        : "text-zinc-200 group-hover:text-violet-400",
                    )}
                  >
                    {campaign.subject}
                  </h4>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {renderStatusBadge(campaign.status)}
                    {(campaign.status === "sending" || campaign.status === "scheduled") && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleControlCampaign(campaign.id, "pause");
                        }}
                        className="text-amber-400 hover:text-amber-300 p-1 rounded-md hover:bg-zinc-800 transition-all cursor-pointer"
                        title="Pause Campaign"
                      >
                        <Pause className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {campaign.status === "paused" && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleControlCampaign(campaign.id, "resume");
                        }}
                        className="text-emerald-400 hover:text-emerald-300 p-1 rounded-md hover:bg-zinc-800 transition-all cursor-pointer"
                        title="Resume Campaign"
                      >
                        <Play className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {["sending", "scheduled", "paused"].includes(campaign.status) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleControlCampaign(campaign.id, "cancel");
                        }}
                        className="text-rose-400 hover:text-rose-300 p-1 rounded-md hover:bg-zinc-800 transition-all cursor-pointer"
                        title="Cancel Campaign"
                      >
                        <Ban className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {campaign.status !== "sending" && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteCampaign(campaign.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 hover:text-rose-500 text-zinc-500 p-1 rounded-md hover:bg-zinc-800 transition-all duration-200 cursor-pointer"
                        title="Delete Campaign"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-sm text-zinc-400 line-clamp-2 leading-relaxed">
                  {campaign.body}
                </p>
                <div className="flex items-center justify-between text-[10px] text-zinc-500 pt-2 border-t border-zinc-800/80">
                  <span className="font-semibold text-zinc-400">
                    {campaign.status === "draft"
                      ? `${campaign.totalCount} recipients`
                      : `${campaign.sentCount} of ${campaign.totalCount} sent`}
                  </span>
                  <span>
                    {campaign.status === "scheduled" && campaign.scheduledAt
                      ? `Scheduled: ${new Date(campaign.scheduledAt).toLocaleString()}`
                      : new Date(campaign.createdAt).toLocaleDateString()}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
