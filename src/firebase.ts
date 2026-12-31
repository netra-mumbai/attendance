import { getApp, getApps, initializeApp } from 'firebase/app';

const firebaseConfig = {
  apiKey: 'AIzaSyAIiOtOEoRPhIpnsBjfFc10gygXD96Zmzk',
  authDomain: 'attendance-c7e9d.firebaseapp.com',
  projectId: 'attendance-c7e9d',
  storageBucket: 'attendance-c7e9d.firebasestorage.app',
  messagingSenderId: '341329183803',
  appId: '1:341329183803:web:730171fc2273f8cbd4481e',
};

export const firebaseApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
