import { Navigate } from 'react-router-dom';

import Translate from '../pages/Translate';
import Recognize from '../pages/Recognize';
import Home from '../pages/Home';
import General from '../pages/General';
import Service from '../pages/Service';
import History from '../pages/History';
import Recent from '../pages/Recent';
import Hotkey from '../pages/Hotkey';
import Record from '../pages/Record';
import Backup from '../pages/Backup';
import About from '../pages/About';

const routes = [
    { path: '/home', element: <Home /> },
    { path: '/record', element: <Record /> },
    { path: '/recent', element: <Recent /> },
    {
        path: '/general',
        element: <General />,
    },
    {
        path: '/translate',
        element: <Translate />,
    },
    {
        path: '/recognize',
        element: <Recognize />,
    },
    {
        path: '/hotkey',
        element: <Hotkey />,
    },
    {
        path: '/service',
        element: <Service />,
    },
    {
        path: '/history',
        element: <History />,
    },
    {
        path: '/backup',
        element: <Backup />,
    },
    {
        path: '/about',
        element: <About />,
    },
    {
        path: '*',
        element: <Navigate to='/home' replace />,
    },
];

export default routes;
