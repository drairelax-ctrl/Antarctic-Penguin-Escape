/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { 
  Play, 
  RotateCcw, 
  Trophy, 
  Camera as CameraIcon, 
  CameraOff, 
  Pause, 
  Home,
  Settings,
  X,
  Activity,
  Zap,
  AlertCircle,
  Hand
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from './lib/utils';

// --- MediaPipe Imports ---
import { Hands, Results, HAND_CONNECTIONS } from '@mediapipe/hands';
import { Camera } from '@mediapipe/camera_utils';
import { drawConnectors, drawLandmarks } from '@mediapipe/drawing_utils';

// --- Types ---

type GameState = 'START' | 'MODE_SELECTION' | 'COUNTDOWN' | 'PLAYING' | 'PAUSED' | 'FALLING' | 'GAMEOVER';
type ControlMode = 'MOTION' | 'KEYBOARD';

interface Obstacle {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  speed: number;
  seed: number; // For irregular shapes
}

// --- Constants ---

const CANVAS_WIDTH = 800;
const CANVAS_HEIGHT = 600;
const PENGUIN_SIZE = 64;
const INITIAL_SPEED = 4;
const SPEED_INCREMENT = 0.0008;
const MIN_SPAWN_INTERVAL = 800;
const MAX_SPAWN_INTERVAL = 2000;

// Motion Detection Config
const MOTION_CANVAS_WIDTH = 80;
const MOTION_CANVAS_HEIGHT = 60;
const MOVEMENT_GAIN = 2.2; 
const MOTION_DEADZONE = 8; 

// Jump Physics Constants
const GRAVITY = 0.6;
const JUMP_IMPULSE = -9;
const JUMP_HOLD_FORCE = 0.45;
const MAX_JUMP_HOLD_FRAMES = 25;
const WEBCAM_JUMP_AUTO_HOLD = 18; // Frames to simulate for webcam auto-jump
const JUMP_COOLDOWN_MS = 800;

// Gesture Detection Config
const GESTURE_PERSISTENCE_FRAMES = 2; // Quick response for bounce jump
const VERTICAL_MOTION_THRESHOLD_BASE = 40; 

// --- Helpers ---

const drawPenguin = (ctx: CanvasRenderingContext2D, x: number, y: number, frame: number, jumpY: number = 0, jumpVelocity: number = 0, isFalling: boolean = false, fallProgress: number = 0) => {
  ctx.save();
  
  let sx = 1;
  let sy = 1;

  if (isFalling) {
    ctx.translate(x, y + fallProgress * 40);
    ctx.scale(1 - fallProgress * 0.5, 1 - fallProgress * 0.5);
    ctx.rotate(fallProgress * Math.PI * 0.2);
    ctx.globalAlpha = 1 - fallProgress;
  } else {
    ctx.translate(x, y + jumpY);
    
    // Squash and Stretch based on jump velocity
    if (Math.abs(jumpVelocity) > 2) {
      // Stretching while moving
      sy = 1 + Math.abs(jumpVelocity) * 0.015;
      sx = 1 / sy;
    } else if (jumpY > -5 && jumpY < 0 && jumpVelocity > 0) {
      // Squashing near land
      sy = 0.85;
      sx = 1.15;
    }
    ctx.scale(sx, sy);
  }
  
  // Waddle animation
  const tilt = isFalling ? 0 : Math.sin(frame * 0.1) * 0.05;
  ctx.rotate(tilt);

  // Shadow
  if (!isFalling) {
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.beginPath();
    const shadowSize = Math.max(0.3, 1 - (Math.abs(jumpY) / 180));
    ctx.ellipse(0, (32 - jumpY) / sy, 24 * shadowSize, 8 * shadowSize, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Body (Black)
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.ellipse(0, 0, 28, 34, 0, 0, Math.PI * 2);
  ctx.fill();

  // Belly (White)
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.ellipse(0, 6, 20, 24, 0, 0, Math.PI * 2);
  ctx.fill();

  // Head area (top of belly)
  ctx.beginPath();
  ctx.ellipse(0, -10, 15, 12, 0, 0, Math.PI * 2);
  ctx.fill();

  // Eyes
  ctx.fillStyle = '#000';
  ctx.beginPath();
  ctx.arc(-8, -12, 3, 0, Math.PI * 2);
  ctx.arc(8, -12, 3, 0, Math.PI * 2);
  ctx.fill();

  // Beak
  ctx.fillStyle = '#f97316';
  ctx.beginPath();
  ctx.moveTo(-6, -6);
  ctx.lineTo(6, -6);
  ctx.lineTo(0, 6);
  ctx.closePath();
  ctx.fill();

  // Wings (Black)
  ctx.fillStyle = '#1e293b';
  // Left Wing
  ctx.save();
  ctx.translate(-26, 0);
  ctx.rotate(Math.PI / 6 + Math.sin(frame * 0.1) * 0.2);
  ctx.beginPath();
  ctx.ellipse(0, 0, 8, 18, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  // Right Wing
  ctx.save();
  ctx.translate(26, 0);
  ctx.rotate(-Math.PI / 6 - Math.sin(frame * 0.1) * 0.2);
  ctx.beginPath();
  ctx.ellipse(0, 0, 8, 18, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Feet
  ctx.fillStyle = '#fbbf24';
  ctx.beginPath();
  ctx.ellipse(-14, 30, 10, 6, 0.2, 0, Math.PI * 2);
  ctx.ellipse(14, 30, 10, 6, -0.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
};

const drawHole = (ctx: CanvasRenderingContext2D, obs: Obstacle) => {
  ctx.save();
  const centerX = obs.x + obs.width / 2;
  const centerY = obs.y + obs.height / 2;
  
  // Outer Cracked Edge
  ctx.fillStyle = '#bae6fd'; 
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const r = (obs.width / 2 + 10) + Math.sin(angle * 3 + obs.seed) * 15;
    const dx = Math.cos(angle) * r;
    const dy = Math.sin(angle) * r * (obs.height / obs.width);
    if (i === 0) ctx.moveTo(centerX + dx, centerY + dy);
    else ctx.lineTo(centerX + dx, centerY + dy);
  }
  ctx.closePath();
  ctx.fill();

  // Dark Water Shadow
  ctx.fillStyle = '#075985'; 
  ctx.beginPath();
  for (let i = 0; i < 12; i++) {
    const angle = (i / 12) * Math.PI * 2;
    const r = (obs.width / 2) + Math.cos(angle * 4 + obs.seed) * 10;
    const dx = Math.cos(angle) * r;
    const dy = Math.sin(angle) * r * (obs.height / obs.width);
    if (i === 0) ctx.moveTo(centerX + dx, centerY + dy);
    else ctx.lineTo(centerX + dx, centerY + dy);
  }
  ctx.closePath();
  ctx.fill();

  // Deep Water
  ctx.fillStyle = '#082f49';
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const angle = (i / 10) * Math.PI * 2;
    const r = (obs.width / 2 - 8) + Math.sin(angle * 2 + obs.seed) * 5;
    const dx = Math.cos(angle) * r;
    const dy = Math.sin(angle) * r * (obs.height / obs.width);
    if (i === 0) ctx.moveTo(centerX + dx, centerY + dy);
    else ctx.lineTo(centerX + dx, centerY + dy);
  }
  ctx.closePath();
  ctx.fill();

  // Ice Fragments
  ctx.fillStyle = '#f0f9ff';
  for (let i = 0; i < 3; i++) {
    const frAngle = i * 2 + obs.seed;
    const frR = obs.width / 2 + 15;
    ctx.beginPath();
    ctx.arc(centerX + Math.cos(frAngle) * frR, centerY + Math.sin(frAngle) * frR * 0.6, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
};

// --- Main App ---

export default function App() {
  // Game States
  const [gameState, setGameState] = useState<GameState>('START');
  const [controlMode, setControlMode] = useState<ControlMode>('KEYBOARD');
  const [score, setScore] = useState(0);
  const [highScore, setHighScore] = useState(0);
  const [countdown, setCountdown] = useState(3);
  
  // Camera & Motion States
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [leftMotion, setLeftMotion] = useState(0);
  const [rightMotion, setRightMotion] = useState(0);
  const [handDetected, setHandDetected] = useState(false);
  const [fistDetected, setFistDetected] = useState(false);
  const [isJumping, setIsJumping] = useState(false);
  const [jumpY, setJumpY] = useState(0);
  const [jumpHoldTime, setJumpHoldTime] = useState(0);
  const [fallProgress, setFallProgress] = useState(0);
  const [isCalibrating, setIsCalibrating] = useState(false);
  
  // Settings
  const [horizSensitivity, setHorizSensitivity] = useState<'LOW'|'NORMAL'|'HIGH'>('HIGH');
  const [jumpSensitivity, setJumpSensitivity] = useState<'LOW'|'NORMAL'|'HIGH'>('NORMAL');
  const [isMovementInverted, setIsMovementInverted] = useState(true);
  
  // Debug State
  const [lastJumpSource, setLastJumpSource] = useState<'Spacebar' | 'Button' | 'Webcam' | 'None'>('None');
  const [jumpCooldownRemaining, setJumpCooldownRemaining] = useState(0);
  const [controlState, setControlState] = useState<'idle'|'moveLeft'|'moveRight'|'jump'>('idle');
  
  // Refs
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const motionCanvasRef = useRef<HTMLCanvasElement>(null);
  const handOverlayRef = useRef<HTMLCanvasElement>(null);
  const handsRef = useRef<Hands | null>(null);
  const cameraRef = useRef<Camera | null>(null);
  const requestRef = useRef<number>(null);
  const prevFrameRef = useRef<Uint8ClampedArray | null>(null);
  const lastJumpTime = useRef<number>(0);
  const gestureFrameCount = useRef<number>(0);
  const neutralYRef = useRef<number | null>(null);
  const verticalHistory = useRef<number[]>([]);
  
  // Physics Refs
  const penguinYVel = useRef<number>(0);
  const currentJumpHoldFrames = useRef<number>(0);
  const isInputHeld = useRef<boolean>(false);
  const isAutoHolding = useRef<boolean>(false);
  
  const penguinX = useRef<number>(CANVAS_WIDTH / 2);
  const penguinJumpY = useRef<number>(0);
  const rawTargetX = useRef<number>(0.5); 
  const obstacles = useRef<Obstacle[]>([]);
  const lastSpawnTime = useRef<number>(0);
  const gameSpeed = useRef<number>(INITIAL_SPEED);
  const frameCounter = useRef<number>(0);

  // --- Camera Logic ---

  const initCamera = async () => {
    setCameraError(null);
    try {
      const hands = new Hands({
        locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
      });

      hands.setOptions({
        maxNumHands: 1,
        modelComplexity: 1,
        minDetectionConfidence: 0.5,
        minTrackingConfidence: 0.5
      });

      hands.onResults((results: Results) => {
        onHandResults(results);
      });

      handsRef.current = hands;

      const stream = await navigator.mediaDevices.getUserMedia({ 
        video: { width: 320, height: 240, facingMode: 'user' },
        audio: false 
      });

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        
        const camera = new Camera(videoRef.current, {
          onFrame: async () => {
            if (handsRef.current && videoRef.current) {
              await handsRef.current.send({ image: videoRef.current });
            }
            processMotion();
          },
          width: 320,
          height: 240
        });

        cameraRef.current = camera;
        camera.start().then(() => {
          setCameraActive(true);
          setCameraReady(true);
        });
      }
    } catch (err: any) {
      console.error('Camera/Hands Access Error:', err);
      let msg = '카메라 또는 인식 모듈을 시작할 수 없습니다.';
      if (err.name === 'NotAllowedError') msg = '카메라 권한이 거부되었습니다.';
      setCameraError(msg);
      setCameraActive(false);
      setCameraReady(false);
    }
  };

  const stopCamera = () => {
    if (cameraRef.current) {
      cameraRef.current.stop();
      cameraRef.current = null;
    }
    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach(track => track.stop());
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setCameraReady(false);
    prevFrameRef.current = null;
    setHandDetected(false);
    setFistDetected(false);
  };

  const onHandResults = (results: Results) => {
    // Canvas Visualization
    const overlay = handOverlayRef.current;
    if (overlay) {
      const ctx = overlay.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, overlay.width, overlay.height);
        if (results.multiHandLandmarks) {
          for (const landmarks of results.multiHandLandmarks) {
            drawConnectors(ctx, landmarks, HAND_CONNECTIONS, { color: '#00FF00', lineWidth: 2 });
            drawLandmarks(ctx, landmarks, { color: '#FF0000', lineWidth: 1, radius: 2 });
          }
        }
      }
    }

    if (!results.multiHandLandmarks || results.multiHandLandmarks.length === 0) {
      setHandDetected(false);
      setFistDetected(false);
      isAutoHolding.current = false;
      return;
    }

    setHandDetected(true);
    const landmarks = results.multiHandLandmarks[0];

    // Fist detection: Check if tips of index, middle, ring, pinky are below their MCP joints (Y is inverted)
    const isFist = [8, 12, 16, 20].every(tipIdx => {
      const mcpIdx = tipIdx - 3;
      return landmarks[tipIdx].y > landmarks[mcpIdx].y;
    });

    setFistDetected(isFist);

    if (gameState === 'PLAYING') {
      // Trigger jump if not jumping OR continue holding
      if (!isJumping) {
        jumpPenguin('Webcam');
      }
      isAutoHolding.current = true;
    }
  };

  const calibrateNeutral = () => {
    setIsCalibrating(true);
    setTimeout(() => {
      // Logic for calibration if needed, but the current request 
      // asks for a button that might just reset states.
      // For now, we'll just clear histories or set a reference point.
      neutralYRef.current = null; 
      verticalHistory.current = [];
      setIsCalibrating(false);
    }, 800);
  };

  // --- Motion Detection Logic ---

  const jumpPenguin = useCallback((source: 'Spacebar' | 'Button' | 'Webcam') => {
    const now = Date.now();
    if (isJumping || now - lastJumpTime.current < JUMP_COOLDOWN_MS) return;
    
    setIsJumping(true);
    setLastJumpSource(source);
    lastJumpTime.current = now;
    setControlState('jump');
    
    // Physics Impulse
    penguinYVel.current = JUMP_IMPULSE;
    currentJumpHoldFrames.current = 0;
    
    if (source === 'Spacebar') {
      isInputHeld.current = true;
      isAutoHolding.current = false;
    } else if (source === 'Webcam') {
      isInputHeld.current = false;
      isAutoHolding.current = true;
    } else {
      // Button trigger uses a medium fixed hold
      isInputHeld.current = false;
      isAutoHolding.current = true;
      setTimeout(() => {
        isAutoHolding.current = false;
      }, 400); 
    }
  }, [isJumping]);

  const processMotion = useCallback(() => {
    if (!cameraReady || !videoRef.current || !motionCanvasRef.current || controlMode !== 'MOTION') return;

    const video = videoRef.current;
    const canvas = motionCanvasRef.current;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const currentFrame = imageData.data;

    if (prevFrameRef.current) {
      const prevFrame = prevFrameRef.current;
      let lSum = 0;
      let rSum = 0;
      
      const horizSensitivityVal = horizSensitivity === 'LOW' ? 0.3 : horizSensitivity === 'NORMAL' ? 0.5 : 0.8;
      const adaptiveThreshold = 22 + (1.0 - horizSensitivityVal) * 50;
      const w = canvas.width;
      const h = canvas.height;

      for (let i = 0; i < currentFrame.length; i += 4) {
        const rDiff = Math.abs(currentFrame[i] - prevFrame[i]);
        const gDiff = Math.abs(currentFrame[i+1] - prevFrame[i+1]);
        const bDiff = Math.abs(currentFrame[i+2] - prevFrame[i+2]);
        const diff = (rDiff + gDiff + bDiff) / 3;

        if (diff > adaptiveThreshold) {
          const pixelIndex = i / 4;
          const x = pixelIndex % w;
          
          if (x < w * 0.35) {
            lSum += diff;
          } else if (x > w * 0.65) {
            rSum += diff;
          }
        }
      }

      const maxMotion = (w * h * 0.1); 
      const lScaled = Math.min(100, (lSum / maxMotion) * 100);
      const rScaled = Math.min(100, (rSum / maxMotion) * 100);
      
      setLeftMotion(lScaled);
      setRightMotion(rScaled);

      // Horizontal Movement
      let diffRaw = rScaled - lScaled;
      if (isMovementInverted) diffRaw = lScaled - rScaled;
      
      const DEADZONE = 12;
      if (Math.abs(diffRaw) > DEADZONE) {
        const moveStep = (diffRaw / 100) * MOVEMENT_GAIN * horizSensitivityVal;
        rawTargetX.current = Math.max(0, Math.min(1, rawTargetX.current + moveStep));
        setControlState(diffRaw > 0 ? 'moveRight' : 'moveLeft');
      } else {
        setControlState('idle');
      }
    }

    prevFrameRef.current = currentFrame;
  }, [cameraReady, horizSensitivity, isMovementInverted, controlMode]);

  useEffect(() => {
    // Note: processMotion is now called via Camera onFrame callback
    // No need for a separate requestAnimationFrame loop here
  }, [cameraActive, cameraReady]);

  // --- Game Loop ---

  const resetGame = () => {
    obstacles.current = [];
    penguinX.current = CANVAS_WIDTH / 2;
    penguinJumpY.current = 0;
    rawTargetX.current = 0.5;
    setScore(0);
    gameSpeed.current = INITIAL_SPEED;
    lastSpawnTime.current = 0;
    setIsJumping(false);
    setJumpY(0);
    setLastJumpSource('None');
    lastJumpTime.current = 0;
    penguinYVel.current = 0;
    currentJumpHoldFrames.current = 0;
    isInputHeld.current = false;
    isAutoHolding.current = false;
  };

  const handlePause = () => setGameState('PAUSED');
  const handleResume = () => setGameState('PLAYING');
  const handleMainMenu = () => {
    setGameState('START');
    stopCamera();
    resetGame();
  };

  const handleSelectMode = (mode: ControlMode) => {
    setControlMode(mode);
    if (mode === 'MOTION') {
      initCamera();
    } else {
      stopCamera();
      handleStartGame();
    }
  };

  const handleStartGame = () => {
    resetGame();
    setGameState('COUNTDOWN');
    setCountdown(3);
  };

  const handleStart = () => {
    setGameState('MODE_SELECTION');
  };

  const update = useCallback((time: number) => {
    if (gameState !== 'PLAYING') return;

    // --- Jump Physics ---
    if (isJumping) {
      // Apply gravity
      penguinYVel.current += GRAVITY;

      // Apply hold-to-jump boost (either from spacebar or auto-hold for gestures)
      const canBoost = (isInputHeld.current || isAutoHolding.current) && currentJumpHoldFrames.current < MAX_JUMP_HOLD_FRAMES;
      
      if (canBoost) {
        penguinYVel.current -= JUMP_HOLD_FORCE;
        currentJumpHoldFrames.current++;
        setJumpHoldTime(currentJumpHoldFrames.current);
      }

      // Update position
      penguinJumpY.current += penguinYVel.current;

      // Landing detection
      if (penguinJumpY.current >= 0) {
        penguinJumpY.current = 0;
        penguinYVel.current = 0;
        setIsJumping(false);
        setControlState('idle');
        currentJumpHoldFrames.current = 0;
        setJumpHoldTime(0);
      }
      setJumpY(penguinJumpY.current);
    }

    // Update Cooldown State for Debug
    const cooldownLeft = Math.max(0, JUMP_COOLDOWN_MS - (Date.now() - lastJumpTime.current));
    setJumpCooldownRemaining(cooldownLeft);

    // --- Horizontal Movement ---
    const targetX = rawTargetX.current * CANVAS_WIDTH;
    const lerp = isJumping ? 0.05 : 0.12; // Slower air control
    penguinX.current += (targetX - penguinX.current) * lerp;
    
    // Confine to screen
    penguinX.current = Math.max(PENGUIN_SIZE / 2, Math.min(CANVAS_WIDTH - PENGUIN_SIZE / 2, penguinX.current));

    // Better Spacing Logic
    const currentSpawnInterval = Math.max(MIN_SPAWN_INTERVAL, MAX_SPAWN_INTERVAL - (score * 10));
    if (time - lastSpawnTime.current > currentSpawnInterval) {
      const width = 110 + Math.random() * 80;
      const height = 70 + Math.random() * 30;
      
      // Lane logic (3 lanes roughly)
      const lane = Math.floor(Math.random() * 3);
      const laneWidth = CANVAS_WIDTH / 3;
      const x = lane * laneWidth + (laneWidth - width) / 2;

      // Check if too close to last
      const tooClose = obstacles.current.some(o => Math.abs(o.y) < 150 && Math.abs(o.x - x) < 100);

      if (!tooClose) {
        obstacles.current.push({
          id: Date.now() + Math.random(),
          x,
          y: -120,
          width,
          height,
          speed: gameSpeed.current,
          seed: Math.random() * 100
        });
        lastSpawnTime.current = time;
      }
    }

    // Move obstacles
    obstacles.current = obstacles.current.map(obs => ({
      ...obs,
      y: obs.y + obs.speed
    })).filter(obs => {
      if (obs.y > CANVAS_HEIGHT) {
        setScore(s => s + 1);
        return false;
      }
      return true;
    });

    gameSpeed.current += SPEED_INCREMENT;

    // Collision Detection (Jump protection)
    if (isJumping && Math.abs(penguinJumpY.current) > 35) {
      // Pass over holes during peak of jump
    } else {
      const pBounds = {
        x: penguinX.current - 18,
        y: CANVAS_HEIGHT - 95,
        w: 36,
        h: 20 // Narrower for fairer perspective
      };

      const collision = obstacles.current.find(obs => (
        pBounds.x < obs.x + obs.width - 15 &&
        pBounds.x + pBounds.w > obs.x + 15 &&
        pBounds.y < obs.y + obs.height - 10 &&
        pBounds.y + pBounds.h > obs.y + 10
      ));

      if (collision) {
        setGameState('FALLING');
        setFallProgress(0);
        penguinJumpY.current = 0; // Reset jump calculations on fall
        setJumpY(0);
        
        let startFall = performance.now();
        const animateFall = (t: number) => {
          const p = (t - startFall) / 1000;
          if (p < 1) {
            setFallProgress(p);
            requestAnimationFrame(animateFall);
          } else {
            setGameState('GAMEOVER');
            if (score > highScore) setHighScore(score);
          }
        };
        requestAnimationFrame(animateFall);
      }
    }
  }, [gameState, score, highScore, isJumping, jumpY]);

  const render = (time: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    frameCounter.current++;

    // Background
    ctx.fillStyle = '#f0f9ff'; // Arctic white/blue
    ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

    // Grid lines (ice cracks)
    ctx.strokeStyle = '#e0f2fe';
    ctx.lineWidth = 2;
    const scroll = (gameState === 'PLAYING') ? (time * 0.2) % 100 : 0;
    for (let y = scroll; y < CANVAS_HEIGHT; y += 100) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(CANVAS_WIDTH, y); ctx.stroke();
    }
    for (let x = 0; x < CANVAS_WIDTH; x += 100) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, CANVAS_HEIGHT); ctx.stroke();
    }

    // Update & Draw
    if (gameState === 'PLAYING') update(time);
    
    obstacles.current.forEach(obs => drawHole(ctx, obs));
    
    const falling = gameState === 'FALLING';
    drawPenguin(
      ctx, 
      penguinX.current, 
      CANVAS_HEIGHT - 100, 
      frameCounter.current, 
      jumpY,
      penguinYVel.current,
      falling, 
      fallProgress
    );

    requestRef.current = requestAnimationFrame(render);
  };

  useEffect(() => {
    requestRef.current = requestAnimationFrame(render);
    return () => {
      if (requestRef.current) cancelAnimationFrame(requestRef.current);
    };
  }, [gameState, update]);

  // Countdown effect
  useEffect(() => {
    if (gameState === 'COUNTDOWN') {
      if (countdown > 0) {
        const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
        return () => clearTimeout(timer);
      } else {
        setGameState('PLAYING');
      }
    }
  }, [gameState, countdown]);

  useEffect(() => {
    if (controlMode === 'MOTION' && cameraReady && gameState === 'MODE_SELECTION') {
      handleStartGame();
    }
  }, [cameraReady, controlMode, gameState]);

  // Keyboard controls
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Global shortcuts
      if (e.key === 'p' || e.key === 'P') {
        if (gameState === 'PLAYING') setGameState('PAUSED');
        else if (gameState === 'PAUSED') setGameState('PLAYING');
      }
      if (e.key === 'r' || e.key === 'R') {
        if (gameState === 'PLAYING' || gameState === 'GAMEOVER' || gameState === 'PAUSED') {
          handleStart();
        }
      }
      if (e.key === 'Escape') {
        handleMainMenu();
      }

      if (gameState !== 'PLAYING') return;
      
      const step = 0.08;
      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
        rawTargetX.current = Math.max(0, rawTargetX.current - step);
      }
      if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
        rawTargetX.current = Math.min(1, rawTargetX.current + step);
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) jumpPenguin('Spacebar');
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        isInputHeld.current = false;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [gameState, jumpPenguin]);

  return (
    <div className="relative w-full h-screen bg-slate-950 flex items-center justify-center overflow-hidden font-sans select-none">
      
      {/* Background Decor */}
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,_var(--tw-gradient-stops))] from-blue-900/20 via-transparent to-transparent opacity-50" />

      {/* Main Game Container */}
      <div className="relative bg-white rounded-[40px] shadow-[0_32px_64px_-16px_rgba(0,0,0,0.5)] overflow-hidden border-[12px] border-slate-900 w-full max-w-4xl aspect-[4/3]">
        
        <canvas 
          ref={canvasRef}
          width={CANVAS_WIDTH}
          height={CANVAS_HEIGHT}
          className="w-full h-full block bg-white"
        />

        {/* HUD: Score */}
        <div className="absolute top-8 left-8 flex flex-col gap-2">
          <div className="bg-white/90 backdrop-blur px-6 py-3 rounded-2xl shadow-xl border border-blue-100 flex items-center gap-4">
             <Trophy className="w-6 h-6 text-yellow-500 fill-current" />
             <div className="flex flex-col">
                <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none mb-1">Score</span>
                <span className="text-3xl font-black text-slate-900 leading-none tabular-nums tracking-tighter">{score}</span>
             </div>
          </div>
          <div className="px-4 py-1.5 bg-slate-900/80 backdrop-blur rounded-full text-[10px] font-bold text-white/70 uppercase tracking-widest self-start">
            Best: {highScore}
          </div>
        </div>

        {/* HUD: Controls Info */}
        <div className="absolute bottom-8 right-8 flex flex-col items-end gap-3 translate-y-[-100px] md:translate-y-0">
          <div className="px-4 py-3 bg-white/90 backdrop-blur rounded-2xl border border-slate-200 shadow-xl flex flex-col gap-2 min-w-[200px]">
             {controlMode === 'KEYBOARD' ? (
               <>
                 <div className="flex items-center justify-between gap-4">
                   <div className="flex gap-1">
                      <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center border border-slate-200 text-xs font-bold text-slate-600">A</div>
                      <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center border border-slate-200 text-xs font-bold text-slate-600">D</div>
                   </div>
                   <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">이동</span>
                 </div>
                 <div className="flex items-center justify-between gap-4">
                   <div className="px-3 h-8 rounded-lg bg-slate-100 flex items-center justify-center border border-slate-200 text-[10px] font-bold text-slate-600">SPACE</div>
                   <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">점프</span>
                 </div>
               </>
             ) : (
               <>
                 <div className="flex items-center gap-3">
                    <Activity className="w-4 h-4 text-blue-500 animate-pulse" />
                    <span className="text-[10px] font-black text-slate-700 uppercase tracking-widest">몸 좌우: 이동</span>
                 </div>
                <div className="flex items-center gap-3">
                   <Hand className="w-4 h-4 text-yellow-500 animate-bounce" />
                   <span className="text-[10px] font-black text-slate-700 uppercase tracking-widest">주먹/손 보이기: 점프</span>
                </div>
                <div className="flex items-center gap-3">
                   <Zap className="w-4 h-4 text-slate-400" />
                   <span className="text-[10px] font-black text-slate-700 uppercase tracking-widest">SPACEBAR: 점프</span>
                </div>
                <div className="text-[8px] font-bold text-slate-400 uppercase tracking-tight text-right w-full">고개/몸 동작 사용 안함</div>
               </>
             )}
          </div>
        </div>

        {/* Camera Feed Context Box (Top Right) */}
        {controlMode === 'MOTION' && (
          <div className="absolute top-8 right-8 flex flex-col items-end gap-4 pointer-events-auto">
            <div className="relative w-56 aspect-[4/3] bg-slate-950 rounded-[32px] border-4 border-slate-900 shadow-2xl overflow-hidden group">
               <video 
                ref={videoRef}
                className="w-full h-full object-cover scale-x-[-1]"
                playsInline
                autoPlay
                muted
               />

               {/* Hand Landmarks Overlay */}
               <canvas 
                ref={handOverlayRef}
                width={320}
                height={240}
                className="absolute inset-0 w-full h-full object-cover scale-x-[-1] pointer-events-none"
               />
               
               {/* Motion Debug Overlay (Subtle) */}
               <div className="absolute inset-0 flex items-end justify-between px-2 py-4 pointer-events-none gap-1 opacity-40">
                  <div className="w-1.5 h-full bg-slate-800/50 rounded-full overflow-hidden flex flex-col justify-end">
                    <motion.div className="w-full bg-blue-400" animate={{ height: `${leftMotion}%` }} />
                  </div>
                  <div className="w-1.5 h-full bg-slate-800/50 rounded-full overflow-hidden flex flex-col justify-end">
                    <motion.div className="w-full bg-blue-400" animate={{ height: `${rightMotion}%` }} />
                  </div>
                  <div className="w-1.5 h-full bg-slate-800/50 rounded-full overflow-hidden flex flex-col justify-end">
                    <motion.div className="w-full bg-yellow-400" animate={{ height: `${handDetected ? 100 : 0}%` }} />
                  </div>
               </div>
  
               {/* Status Overlay */}
               {!cameraActive && (
                 <div className="absolute inset-0 bg-slate-950 flex flex-col items-center justify-center gap-3">
                    <CameraOff className="w-10 h-10 text-slate-800" />
                    <span className="text-[8px] font-black text-slate-700 uppercase tracking-widest">Camera Offline</span>
                 </div>
               )}
               
               {cameraActive && !cameraReady && (
                 <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm flex flex-col items-center justify-center gap-3">
                    <div className="w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
                    <span className="text-[8px] font-black text-blue-400 uppercase tracking-widest">Connecting...</span>
                 </div>
               )}
               
               {/* Debug Stats Tooltip on Hover */}
               <div className="absolute inset-x-2 bottom-2 bg-black/80 backdrop-blur rounded-xl p-2 text-[6px] text-white font-mono uppercase tracking-[0.15em] opacity-0 group-hover:opacity-100 transition-opacity flex flex-col gap-1">
                  <div className="flex justify-between border-b border-white/10 pb-1 mb-1"><span className="text-blue-400">MODE:</span> <span>{controlMode}</span></div>
                  <div className="flex justify-between"><span>L-MOTION:</span> <span>{Math.round(leftMotion)}</span></div>
                  <div className="flex justify-between"><span>R-MOTION:</span> <span>{Math.round(rightMotion)}</span></div>
                  <div className="flex justify-between"><span>HAND:</span> <span className={cn(handDetected ? "text-green-400" : "text-white")}>{handDetected ? 'DETECTED' : 'NONE'}</span></div>
                  <div className="flex justify-between"><span>FIST:</span> <span className={cn(fistDetected ? "text-yellow-400" : "text-white")}>{fistDetected ? 'YES' : 'NO'}</span></div>
                  <div className="flex justify-between"><span>SOURCE:</span> <span>{lastJumpSource}</span></div>
                  <div className="flex justify-between"><span>COOLDOWN:</span> <span>{Math.round(jumpCooldownRemaining)}ms</span></div>
                  <div className="flex justify-between border-t border-white/10 pt-1 mt-1"><span>Jumping:</span> <span className={cn(isJumping ? "text-yellow-400" : "text-white")}>{isJumping ? 'ACTIVE' : 'READY'}</span></div>
               </div>
            </div>
  
            <div className="flex flex-col gap-2 scale-90 origin-top-right">
              <div className="flex gap-2">
                {!cameraActive ? (
                  <button 
                    onClick={initCamera}
                    className="flex items-center gap-2 px-5 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl shadow-lg transition-all hover:scale-105 active:scale-95 text-[10px] font-black uppercase tracking-wider whitespace-nowrap"
                  >
                    <CameraIcon className="w-3.5 h-3.5" />
                    카메라 켜기
                  </button>
                ) : (
                  <button 
                    onClick={stopCamera}
                    className="flex items-center gap-2 px-5 py-3 bg-slate-800 hover:bg-slate-900 text-white rounded-2xl shadow-lg transition-all hover:scale-105 active:scale-95 text-[10px] font-black uppercase tracking-wider whitespace-nowrap"
                  >
                    <CameraOff className="w-3.5 h-3.5" />
                    카메라 끄기
                  </button>
                )}
              </div>
              
              {cameraActive && (
                <button 
                  onClick={calibrateNeutral}
                  disabled={isCalibrating}
                  className={cn(
                    "w-full flex items-center justify-center gap-2 px-5 py-3 rounded-2xl shadow-lg transition-all text-[10px] font-black uppercase tracking-wider border",
                    isCalibrating ? "bg-yellow-400 text-slate-900 border-yellow-500 animate-pulse" : "bg-white text-slate-800 border-slate-200 hover:bg-slate-50"
                  )}
                >
                  <RotateCcw className={cn("w-3.5 h-3.5", isCalibrating && "animate-spin")} />
                  {isCalibrating ? "교정 중..." : "기본 자세 설정"}
                </button>
              )}
              
              {cameraActive && (
                <div className="flex flex-col gap-2 p-3 bg-white/90 backdrop-blur rounded-[24px] border border-slate-200 shadow-xl">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[8px] font-black text-slate-400 uppercase tracking-widest">좌우 감도</span>
                    <div className="flex bg-slate-100 p-1 rounded-xl">
                      {(['LOW', 'NORMAL', 'HIGH'] as const).map((mode) => (
                        <button
                          key={mode}
                          onClick={() => setHorizSensitivity(mode)}
                          className={cn(
                            "px-2.5 py-1.5 rounded-lg text-[7px] font-black uppercase tracking-widest transition-all",
                            horizSensitivity === mode ? "bg-white text-slate-900 shadow-sm" : "text-slate-400 hover:text-slate-600"
                          )}
                        >
                          {mode}
                        </button>
                      ))}
                    </div>
                  </div>
  
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[8px] font-black text-slate-400 uppercase tracking-widest">점프 감도</span>
                    <div className="flex bg-slate-100 p-1 rounded-xl">
                      {(['LOW', 'NORMAL', 'HIGH'] as const).map((mode) => (
                        <button
                          key={mode}
                          onClick={() => setJumpSensitivity(mode)}
                          className={cn(
                            "px-2.5 py-1.5 rounded-lg text-[7px] font-black uppercase tracking-widest transition-all",
                            jumpSensitivity === mode ? "bg-white text-slate-900 shadow-sm" : "text-slate-400 hover:text-slate-600"
                          )}
                        >
                          {mode}
                        </button>
                      ))}
                    </div>
                  </div>
                  
                  <button 
                    onClick={() => setIsMovementInverted(!isMovementInverted)}
                    className="w-full py-2 bg-slate-50 border border-slate-200 rounded-xl text-[8px] font-black text-slate-500 uppercase tracking-widest hover:bg-slate-100 transition-all"
                  >
                    좌우 반전: {isMovementInverted ? 'ON' : 'OFF'}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Hidden Motion Processing Canvas */}
        <canvas 
          ref={motionCanvasRef}
          width={MOTION_CANVAS_WIDTH}
          height={MOTION_CANVAS_HEIGHT}
          className="hidden"
        />

        {/* --- Screens --- */}

        <AnimatePresence>
          {gameState === 'START' && (
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-blue-50/90 backdrop-blur-xl z-[100] flex flex-col items-center justify-center p-12 text-center"
            >
              <motion.div
                animate={{ y: [0, -20, 0], scale: [1, 1.05, 1] }}
                transition={{ duration: 3, repeat: Infinity, ease: "easeInOut" }}
                className="mb-10 w-48 h-48 bg-white rounded-[40px] shadow-2xl flex items-center justify-center p-8 border-8 border-white"
              >
                <svg viewBox="0 0 100 100" className="w-full h-full drop-shadow-xl">
                  <circle cx="50" cy="50" r="45" fill="#1e293b" />
                  <circle cx="50" cy="58" r="32" fill="#fff" />
                  <circle cx="38" cy="42" r="5" fill="#000" />
                  <circle cx="62" cy="42" r="5" fill="#000" />
                  <path d="M42 50 L58 50 L50 65 Z" fill="#f97316" />
                </svg>
              </motion.div>

              <h1 className="text-6xl font-black text-slate-900 mb-8 tracking-tighter uppercase italic">
                Antarctic <span className="text-blue-600">Escape</span>
              </h1>
              
              <button
                onClick={handleStart}
                className="group relative px-12 py-6 bg-slate-900 hover:bg-slate-800 text-white rounded-[32px] font-black text-2xl shadow-2xl transition-all hover:scale-[1.05] active:scale-95 flex items-center gap-4"
              >
                <Play className="w-8 h-8 fill-current text-blue-400" />
                <span>게임 시작</span>
              </button>
            </motion.div>
          )}

          {gameState === 'MODE_SELECTION' && (
            <motion.div 
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9 }}
              className="absolute inset-0 bg-blue-600/95 z-[101] flex flex-col items-center justify-center p-12 text-center text-white"
            >
              <h2 className="text-5xl font-black mb-12 tracking-tighter uppercase italic">플레이 모드를 선택하세요</h2>
              
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8 w-full max-w-3xl">
                <button
                  onClick={() => handleSelectMode('MOTION')}
                  className="bg-white/10 hover:bg-white/20 backdrop-blur rounded-[48px] p-10 border-4 border-white/20 transition-all hover:scale-105 group text-left"
                >
                  <div className="w-20 h-20 bg-blue-400/30 rounded-3xl flex items-center justify-center mb-6">
                    <Activity className="w-10 h-10 text-white" />
                  </div>
                  <h3 className="text-3xl font-black mb-3">몸으로 플레이</h3>
                  <p className="text-blue-100 font-bold mb-6 text-sm">카메라 앞에서 움직여 펭귄을 조작합니다.</p>
                  <div className="inline-flex items-center gap-2 px-4 py-2 bg-blue-400/40 rounded-full text-[10px] font-black uppercase tracking-widest group-hover:bg-blue-400/60">
                    권장: 넓은 공간
                  </div>
                </button>

                <button
                  onClick={() => handleSelectMode('KEYBOARD')}
                  className="bg-white/10 hover:bg-white/20 backdrop-blur rounded-[48px] p-10 border-4 border-white/20 transition-all hover:scale-105 group text-left"
                >
                  <div className="w-20 h-20 bg-slate-400/30 rounded-3xl flex items-center justify-center mb-6">
                    <div className="flex gap-1">
                      <div className="w-6 h-6 bg-white/40 rounded-sm" />
                      <div className="w-6 h-6 bg-white/40 rounded-sm" />
                    </div>
                  </div>
                  <h3 className="text-3xl font-black mb-3">키보드로 플레이</h3>
                  <p className="text-blue-100 font-bold mb-6 text-sm">A, D 키와 스페이스바로 조작합니다.</p>
                  <div className="inline-flex items-center gap-2 px-4 py-2 bg-slate-400/40 rounded-full text-[10px] font-black uppercase tracking-widest group-hover:bg-slate-400/60">
                    권장: 빠르고 정확함
                  </div>
                </button>
              </div>

              {cameraError && (
                <div className="mt-12 p-6 bg-red-500/20 backdrop-blur border-2 border-red-500/30 rounded-3xl flex items-center gap-4 text-left max-w-lg">
                  <AlertCircle className="w-8 h-8 text-red-200" />
                  <div>
                    <p className="font-black text-sm text-red-100 uppercase tracking-widest mb-1">카메라 오류</p>
                    <p className="font-bold text-red-200 text-xs">{cameraError} 키보드 모드를 이용해 주세요.</p>
                  </div>
                </div>
              )}
            </motion.div>
          )}

          {gameState === 'COUNTDOWN' && (
            <motion.div 
              initial={{ scale: 3, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0, opacity: 0 }}
              key={countdown}
              className="absolute inset-0 z-50 flex items-center justify-center pointer-events-none"
            >
              <span className="text-[240px] font-black text-blue-600 italic drop-shadow-[0_20px_60px_rgba(37,99,235,0.5)]">
                {countdown > 0 ? countdown : 'START!'}
              </span>
            </motion.div>
          )}

          {gameState === 'PAUSED' && (
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 z-[110] bg-slate-950/70 backdrop-blur-md flex items-center justify-center p-6"
            >
              <div className="bg-white rounded-[48px] p-12 max-w-sm w-full text-center shadow-2xl space-y-6">
                <div className="w-20 h-20 bg-blue-50 rounded-[32px] flex items-center justify-center mx-auto">
                   <Pause className="w-10 h-10 text-blue-600" />
                </div>
                <h2 className="text-4xl font-black text-slate-900 tracking-tighter uppercase italic">Paused</h2>
                
                <div className="flex flex-col gap-3">
                  <button onClick={() => setGameState('PLAYING')} className="w-full py-6 bg-blue-600 text-white rounded-3xl font-black text-xl shadow-lg hover:bg-blue-700 transition-all">Resume</button>
                  <button onClick={handleStartGame} className="w-full py-4 text-slate-500 font-black uppercase text-xs tracking-widest hover:text-slate-800 transition-all border border-slate-100 rounded-2xl">Restart</button>
                  
                  <div className="flex gap-2">
                    <button 
                      onClick={() => handleSelectMode(controlMode === 'KEYBOARD' ? 'MOTION' : 'KEYBOARD')} 
                      className="flex-1 py-4 bg-slate-100 text-slate-600 rounded-2xl font-black text-[10px] uppercase tracking-widest hover:bg-slate-200 transition-all"
                    >
                      {controlMode === 'KEYBOARD' ? 'MOTION MODE' : 'KEYBOARD MODE'} 전환
                    </button>
                    <button onClick={handleMainMenu} className="flex-1 py-4 border-2 border-slate-100 rounded-2xl text-slate-400 font-bold text-[10px] uppercase tracking-widest hover:bg-slate-50 transition-all">Main Menu</button>
                  </div>
                </div>
              </div>
            </motion.div>
          )}

          {gameState === 'GAMEOVER' && (
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              className="absolute inset-0 z-[120] bg-white/95 backdrop-blur-2xl flex items-center justify-center p-8"
            >
              <div className="w-full max-w-sm text-center">
                <div className="text-red-500 font-black uppercase tracking-[0.3em] text-sm mb-4">You Hit A Hole!</div>
                <h2 className="text-6xl font-black text-slate-900 mb-8 tracking-tighter italic">GAME<br/><span className="text-red-600">OVER</span></h2>
                
                <div className="bg-slate-50 rounded-[40px] p-10 shadow-inner mb-10 border border-slate-100 flex flex-col items-center">
                   <div className="text-[10px] font-black text-slate-300 uppercase tracking-widest mb-2">Total Score</div>
                   <div className="text-7xl font-black text-slate-900 mb-2 tabular-nums">{score}</div>
                   {score >= highScore && score > 0 && (
                     <div className="px-4 py-1.5 bg-yellow-400 text-slate-900 rounded-full text-[10px] font-black uppercase tracking-widest shadow-lg shadow-yellow-400/20">New Record!</div>
                   )}
                </div>

                <div className="flex flex-col gap-4">
                  <button onClick={handleStart} className="w-full py-6 bg-slate-900 text-white rounded-3xl font-black text-xl shadow-2xl hover:bg-slate-800 transition-all flex items-center justify-center gap-3">
                    <RotateCcw className="w-6 h-6" /> 다시 시작하기
                  </button>
                  <button onClick={handleMainMenu} className="w-full py-4 text-slate-400 font-black uppercase text-xs tracking-widest hover:text-slate-600 transition-all">Main Menu</button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Global Action Buttons */}
        {gameState === 'PLAYING' && (
          <div className="absolute bottom-8 left-8 flex gap-4 pointer-events-auto z-10">
            <button 
              onClick={() => setGameState('PAUSED')}
              className="p-5 bg-white/90 hover:bg-white backdrop-blur rounded-3xl text-slate-900 shadow-xl border border-slate-200 transition-all hover:scale-110 active:scale-95"
            >
              <Pause className="w-6 h-6 fill-current" />
            </button>
            <button 
              onClick={() => jumpPenguin('Button')}
              disabled={isJumping}
              className={cn(
                "px-8 py-5 rounded-3xl font-black uppercase tracking-widest text-sm shadow-xl transition-all hover:scale-110 active:scale-95 flex items-center gap-3 border-2",
                isJumping 
                  ? "bg-slate-100 text-slate-300 border-slate-200" 
                  : "bg-yellow-400 hover:bg-yellow-500 text-slate-900 border-yellow-500"
              )}
            >
              <Zap className={cn("w-6 h-6", !isJumping && "fill-current")} />
              점프
            </button>
          </div>
        )}

      </div>

      <style>{`
        @keyframes spin-slow {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        .animate-spin-slow {
          animation: spin-slow 8s linear infinite;
        }
      `}</style>
    </div>
  );
}
