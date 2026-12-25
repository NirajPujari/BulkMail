import { Dispatch, SetStateAction } from "react";

export interface Campaign {
  id: string;
  subject: string;
  body: string;
  recipients: string;
  status: string;
  sentCount: number;
  totalCount: number;
  logs?: string;
  scheduledAt?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
}

export interface RecipientVariableItem {
  email: string;
  variables: Record<string, string>;
}

export interface RecipientDataEditorProps {
  variables: string[];
  setVariables: React.Dispatch<React.SetStateAction<string[]>>;
  recipientItems: RecipientVariableItem[];
  setRecipientItems: React.Dispatch<React.SetStateAction<RecipientVariableItem[]>>;
  syncToTextInput: (items: RecipientVariableItem[]) => void;
}

export interface RecipientPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  subject: string;
  body: string;
  recipients: RecipientVariableItem[];
  senderEmail: string;
}

export interface CampaignComposerProps {
  subject: string;
  setSubject: Dispatch<SetStateAction<string>>
  body: string;
  setBody: Dispatch<SetStateAction<string>>
  recipientInput: string;
  setRecipientInput: Dispatch<SetStateAction<string>>
  variables: string[];
  setVariables: Dispatch<SetStateAction<string[]>>;
  recipientItems: RecipientVariableItem[];
  setRecipientItems: Dispatch<SetStateAction<RecipientVariableItem[]>>;
  googleConnected: boolean;
  googleEmail: string | null;
  remainingQuota?: number;
  dailyQuotaLimit?: number;
  selectedCampaignId: string | null;
  handleClearSelection: () => void;
  handleSaveCampaign: () => Promise<void>;
  handleLaunchCampaign: () => Promise<void>;
  isSaving: boolean;
  pdfFiles: File[];
  setPdfFiles: Dispatch<SetStateAction<File[]>>;
  scheduledAt: string;
  setScheduledAt: Dispatch<SetStateAction<string>>;
}

export interface CampaignHistoryProps {
  campaigns: Campaign[];
  loading: boolean;
  selectedCampaignId: string | null;
  handleSelectCampaign: (campaign: Campaign) => void;
  handleDeleteCampaign: (id: string) => Promise<void>;
  handleControlCampaign: (
    campaignId: string,
    action: "pause" | "resume" | "cancel"
  ) => Promise<void>;
}

export interface CampaignSimulatorProps {
  setIsSimulating: (value: boolean) => void;
  simulationProgress: number;
  simulationLogs: string[];
  simulationStats: {
    sent: number;
    failed: number;
    total: number;
  };
  activeCampaignId: string | null;
  activeCampaignStatus: string;
  handleControlCampaign: (
    campaignId: string,
    action: "pause" | "resume" | "cancel"
  ) => Promise<void>;
}

export interface PersonalizationValidationResult {
  usedTags: string[];
  undefinedTags: string[];
  missingValueRecipients: Array<{ email: string; missingTags: string[] }>;
  isValid: boolean;
}
