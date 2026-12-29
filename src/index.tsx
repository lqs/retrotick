// Adds 'px' to numeric style values, which the core of Preact 11 leaves alone
import 'preact/compat';
import { render } from 'preact';
import { App } from './components/App';
import './index.css';

render(<App />, document.getElementById('app')!);
