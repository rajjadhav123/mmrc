// Printed pieces: counter poster (section 16), welcome slip (13.1) and Café Card (13.3).
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Btn, Icon } from './ui';

// drawn outside the app, so printing hides the whole app and leaves only this page
export const Printable = ({ children, onClose }: { children: ReactNode; onClose: () => void }) => createPortal(<div className="print-layer">
  <div className="print-actions"><Btn onClick={() => window.print()}>Print</Btn><Btn kind="ghost" onClick={onClose}>Close</Btn></div>
  <div className="print-area">{children}</div>
</div>, document.body);
const Qr = ({ svg }: { svg: string }) => <div className="qr" dangerouslySetInnerHTML={{ __html: svg }} />; // made by our own server

export const Poster = ({ vendor, canteen, code, svg }: { vendor: string; canteen: string; code: string; svg: string }) => <article className="poster">
  <h1>MMRC Café</h1><p className="big">Scan to pay</p><p>{vendor} · {canteen}</p>
  <Qr svg={svg} />
  <p>Camera not working? Type this code:</p><p className="code">{code}</p>
  <ul className="legend"><li className="FOOD">Green = food</li><li className="BEVERAGE">Brown = tea / coffee</li><li className="MIXED">Split = both</li><li className="NO">Amber, grey or red = do not serve</li></ul>
</article>;

export const Slip = ({ name, empCode, code, svg, url }: { name: string; empCode: string; code: string; svg: string; url: string }) => <article className="slip">
  <h1>MMRC Café</h1><p><b>{name}</b> · staff code <b>{empCode}</b></p>
  <div className="slip-row"><Qr svg={svg} /><div><p>Activation code / एक्टिवेशन कोड</p><p className="code">{code}</p><p>Valid 48 hours, once.</p></div></div>
  <ol>
    <li><Icon name="scan" /><span>Point your phone camera at the QR.<br />फ़ोन का कैमरा QR पर रखें।<br />फोनचा कॅमेरा QR वर धरा.</span></li>
    <li><Icon name="ok" /><span>Type the code above and choose a 4-digit PIN. Keep it secret.<br />ऊपर का कोड लिखें और 4 अंकों का PIN चुनें। किसी को न बताएँ।<br />वरील कोड टाका आणि ४ अंकी PIN निवडा. कोणालाही सांगू नका.</span></li>
    <li><Icon name="food" /><span>To pay: open the app, scan the counter QR, choose items, enter PIN.<br />भुगतान: ऐप खोलें, काउंटर का QR स्कैन करें, चीज़ें चुनें, PIN डालें।<br />पैसे देण्यासाठी: अ‍ॅप उघडा, काउंटरचा QR स्कॅन करा, पदार्थ निवडा, PIN टाका.</span></li>
  </ol>
  <p className="url">{url}</p>
</article>;

/** Paper fallback for when the app or network is down: enter each line once it is back. */
export const BackupSheet = () => <article className="sheet">
  <h1>MMRC Café: system down sheet</h1>
  <p>Check the Café Card or staff ID and write each order. When the system is back, enter it under “Staff card” (the person types their PIN) or “New request”.</p>
  <table><thead><tr>{['Time', 'Staff code', 'Name', 'Items', 'Amount ₹', 'Signature'].map((h) => <th key={h}>{h}</th>)}</tr></thead>
    <tbody>{Array.from({ length: 20 }, (_, i) => <tr key={i}><td /><td /><td /><td /><td /><td /></tr>)}</tbody></table>
</article>;

export const CafeCard = ({ name, empCode, svg }: { name: string; empCode: string; svg: string }) => <article className="cafe-card">
  <Qr svg={svg} /><div><h2>MMRC Café</h2><p className="name">{name}</p><p>{empCode}</p><p className="small">Show at the counter. Keep your PIN secret. Lost? Tell HR.</p></div>
</article>;
