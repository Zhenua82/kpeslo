import { apiRequest } from './api';

const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
];

async function loadIceServers() {
  try {
    const data = await apiRequest('/api/webrtc/ice-servers/');
    if (Array.isArray(data?.iceServers) && data.iceServers.length) return data.iceServers;
  } catch {
    // Keep existing calls functional when the ICE configuration endpoint is
    // unavailable. The backend also returns this same STUN fallback when TURN
    // is not configured.
  }
  return DEFAULT_ICE_SERVERS;
}

export class WebRtcCall {
  constructor({ kind, initiator, sendSignal, onRemoteStream, onState }) {
    this.kind = kind;
    this.initiator = initiator;
    this.sendSignal = sendSignal;
    this.onRemoteStream = onRemoteStream;
    this.onState = onState;
    this.peer = null;
    this.localStream = null;
    this.remoteStream = null;
    this.pendingIceCandidates = [];
    this.callId = null;
    this.signalQueue = Promise.resolve();
    this.targetUserId = null;
  }

  async prepare(callId, targetUserId) {
    this.callId = callId;
    this.targetUserId = targetUserId;
    await this.ensurePeer();
    await this.ensureLocalStream();
  }

  async start(callId, targetUserId) {
    await this.prepare(callId, targetUserId);
    await this.createOffer();
  }

  async createOffer() {
    const offer = await this.peer.createOffer();
    await this.peer.setLocalDescription(offer);
    this.sendSignal({ type: 'webrtc_offer', call_id: this.callId, target_user_id: this.targetUserId, sdp: offer.sdp });
  }

  async accept(callId, targetUserId) {
    this.callId = callId;
    this.targetUserId = targetUserId;
    await this.ensurePeer();
    await this.ensureLocalStream();
  }

  enqueueSignal(operation) {
    const next = this.signalQueue.then(operation);
    this.signalQueue = next.catch(() => {});
    return next;
  }

  handleOffer(sdp) {
    return this.enqueueSignal(async () => {
      await this.ensurePeer();
      await this.ensureLocalStream();
      // This app uses one offerer per call. Ignore a repeated/stale offer.
      if (this.peer.signalingState !== 'stable') return false;
      await this.peer.setRemoteDescription({ type: 'offer', sdp });
      await this.flushIceCandidates();
      const answer = await this.peer.createAnswer();
      await this.peer.setLocalDescription(answer);
      this.sendSignal({ type: 'webrtc_answer', call_id: this.callId, target_user_id: this.targetUserId, sdp: answer.sdp });
      return true;
    });
  }

  handleAnswer(sdp) {
    return this.enqueueSignal(async () => {
      if (!this.peer) return false;
      // An answer is valid only while our local offer is outstanding.
      // WS delivery and REST recovery can expose the same answer twice.
      if (this.peer.signalingState !== 'have-local-offer') return false;
      await this.peer.setRemoteDescription({ type: 'answer', sdp });
      await this.flushIceCandidates();
      return true;
    });
  }

  async flushIceCandidates() {
    const candidates = this.pendingIceCandidates.splice(0);
    for (const candidate of candidates) await this.peer.addIceCandidate(candidate);
  }

  handleIceCandidate(candidate) {
    return this.enqueueSignal(async () => {
      await this.ensurePeer();
      if (!this.peer.remoteDescription) {
        this.pendingIceCandidates.push(candidate);
        return;
      }
      await this.peer.addIceCandidate(candidate);
    });
  }

  async ensurePeer() {
    if (this.peer) return this.peer;
    const iceServers = await loadIceServers();
    this.peer = new RTCPeerConnection({ iceServers });
    this.remoteStream = new MediaStream();
    this.peer.ontrack = (event) => {
      const tracks = event.streams?.[0]?.getTracks?.() || (event.track ? [event.track] : []);
      tracks.forEach((track) => {
        if (!this.remoteStream.getTracks().some((existing) => existing.id === track.id)) {
          this.remoteStream.addTrack(track);
        }
      });
      this.onRemoteStream?.(this.remoteStream);
    };
    this.peer.onicecandidate = (event) => {
      if (!event.candidate) return;
      this.sendSignal({
        type: 'webrtc_ice_candidate',
        call_id: this.callId,
        target_user_id: this.targetUserId,
        candidate: event.candidate.toJSON(),
      });
    };
    this.peer.onconnectionstatechange = () => this.onState?.(this.peer.connectionState);
    return this.peer;
  }

  async ensureLocalStream() {
    if (this.localStream) return this.localStream;
    const constraints = this.kind === 'video'
      ? { audio: true, video: true }
      : { audio: true, video: false };
    this.localStream = await navigator.mediaDevices.getUserMedia(constraints);
    this.localStream.getTracks().forEach((track) => this.peer.addTrack(track, this.localStream));
    return this.localStream;
  }

  getLocalStream() {
    return this.localStream;
  }

  close() {
    this.localStream?.getTracks().forEach((track) => track.stop());
    this.localStream = null;
    this.peer?.close();
    this.peer = null;
    this.remoteStream = null;
    this.pendingIceCandidates = [];
    this.signalQueue = Promise.resolve();
  }
}
