// Every spec file in a browser session shares one origin, so what one leaves in `localStorage` (a
// column choice, the device's owner) would be read by the modules of the next as they load, making
// a spec pass or fail by the order the files happen to run in. Each file starts with it empty.
localStorage.clear();
