//! The transfer task model and its state machine (LAN-004/005/006).
//!
//! The scaffolding stage carries the state machine, the progress model and the task struct.
//! Chunked send and receive, streaming SHA-256, the atomic rename of the temporary file and
//! resuming an interrupted transfer land later (see sections 7 and 8 of the design doc).

use serde::{Deserialize, Serialize};

/// The suggested chunk size. 1-4 MiB is the useful range; tune it against measurements.
pub const DEFAULT_CHUNK_SIZE: usize = 2 * 1024 * 1024;
/// The suffix of the temporary file holding incomplete data. It is renamed onto the target
/// atomically, and only once the checksum matches.
pub const PART_SUFFIX: &str = ".clashnova-part";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Send,
    Receive,
}

/// A transfer's state (the state machine in section 8 of the design doc).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TransferState {
    Pending,
    WaitingApproval,
    Transferring,
    Paused,
    Completed,
    Failed,
    Canceled,
}

impl TransferState {
    /// The transitions the state machine allows. Anything else has to be refused.
    pub fn can_transition_to(self, next: TransferState) -> bool {
        use TransferState::*;
        matches!(
            (self, next),
            (Pending, WaitingApproval)
                | (Pending, Canceled)
                | (Pending, Failed)
                | (WaitingApproval, Transferring)
                | (WaitingApproval, Canceled)
                | (WaitingApproval, Failed)
                | (Transferring, Paused)
                | (Transferring, Completed)
                | (Transferring, Canceled)
                | (Transferring, Failed)
                | (Paused, Transferring)
                | (Paused, Canceled)
                | (Paused, Failed)
        )
    }

    /// A terminal state: nothing transitions out of it.
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            TransferState::Completed | TransferState::Failed | TransferState::Canceled
        )
    }

    /// The outward-facing string, SCREAMING_SNAKE, identical to what is serialized.
    pub fn as_str(self) -> &'static str {
        match self {
            TransferState::Pending => "PENDING",
            TransferState::WaitingApproval => "WAITING_APPROVAL",
            TransferState::Transferring => "TRANSFERRING",
            TransferState::Paused => "PAUSED",
            TransferState::Completed => "COMPLETED",
            TransferState::Failed => "FAILED",
            TransferState::Canceled => "CANCELED",
        }
    }
}

/// Progress, counted in bytes that actually reached the disk and were confirmed
/// (section 7.3 of the design doc).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub task_id: String,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub speed_bps: u64,
    pub eta_secs: Option<u64>,
}

/// The outward-facing snapshot of one transfer task.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferTask {
    pub id: String,
    pub direction: Direction,
    pub peer_alias: String,
    pub peer_fingerprint: String,
    pub file_name: String,
    pub size: u64,
    pub state: TransferState,
    /// The local file path: the source file on the sending side, and the target file once a
    /// receive has finished.
    #[serde(default)]
    pub save_path: Option<String>,
}

/// An update from a transfer in flight. The transport layer reports these, and LanService uses
/// them to keep the task table current, broadcast events and write history.
#[derive(Debug, Clone)]
pub enum TransferUpdate {
    /// The task has started (state=Transferring).
    Started(TransferTask),
    /// Progress, already throttled.
    Progress {
        task_id: String,
        bytes_done: u64,
        bytes_total: u64,
    },
    /// The task has ended (Completed/Failed/Canceled).
    Finished(TransferTask),
}

/// The channel transfer updates come back on.
pub type TransferSink = tokio::sync::mpsc::UnboundedSender<TransferUpdate>;

#[cfg(test)]
mod tests {
    use super::TransferState::*;

    #[test]
    fn valid_and_invalid_transitions() {
        assert!(Pending.can_transition_to(WaitingApproval));
        assert!(WaitingApproval.can_transition_to(Transferring));
        assert!(Transferring.can_transition_to(Paused));
        assert!(Paused.can_transition_to(Transferring));
        assert!(Transferring.can_transition_to(Completed));

        assert!(!Pending.can_transition_to(Completed));
        assert!(!Completed.can_transition_to(Transferring));
        assert!(Completed.is_terminal());
        assert!(!Transferring.is_terminal());
    }
}
