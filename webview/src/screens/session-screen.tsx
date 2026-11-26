import { useState } from 'react';
import { InputBar } from '../components/input-bar';
import { Topbar } from '../components/topbar';
import { EntryList } from '../components/entry-list';
import { JumpControls } from '../components/entry-list/jump-controls';

export function ChatScreen() {
  const [scrolledUp, setScrolledUp] = useState(false);
  return (
    <>
      <Topbar />
      <EntryList
        onScrollAtBottomChange={(atBottom) => setScrolledUp(!atBottom)}
      />
      <JumpControls />
      <div
        className={`chat-input-wrap${scrolledUp ? ' chat-input-scrolled' : ''}`}>
        <InputBar />
      </div>
    </>
  );
}
