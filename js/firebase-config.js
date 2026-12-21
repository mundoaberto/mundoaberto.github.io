import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyCyprHWXYWO7EgAdtqSe9Yxyw-08NGeMNo",
  authDomain: "projeto-mundo-aberto.firebaseapp.com",
  projectId: "projeto-mundo-aberto",
  storageBucket: "projeto-mundo-aberto.firebasestorage.app",
  messagingSenderId: "871290549640",
  appId: "1:871290549640:web:4991b5fdc89831ee74363d",
  measurementId: "G-V179T3H3L7"
};

export const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
