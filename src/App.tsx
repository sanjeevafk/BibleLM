import { useEffect } from 'react';
import HomePage from './pages/HomePage';
import ChatPage from './pages/ChatPage';

export default function App() {
  const path = window.location.pathname;
  useEffect(() => {
    if (path !== '/' && path !== '' && path !== '/chat' && path !== '/chat/') {
      window.history.replaceState(null, '', '/');
    }
  }, [path]);

  if (path === '/chat' || path === '/chat/') return <ChatPage />;
  if (path === '/' || path === '') return <HomePage />;
  return <HomePage />;
}
