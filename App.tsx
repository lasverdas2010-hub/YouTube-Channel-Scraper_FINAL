import React, { useState, useCallback, useEffect, useRef } from 'react';
import { VideoData } from './types';
import { fetchChannelVideosData, extractChannelIdentifier, fetchMostViewedVideosData } from './services/youtubeApi';
import { getDeepContentAnalysis, rankVideosByPerformance } from './services/geminiApi';
import LogView from './components/LogView';
import NumberInput from './components/NumberInput';
import TranscriptionModal from './components/TranscriptionModal';
import { translations } from './lib/translations';
import { useHistoryStorage } from './hooks/useHistoryStorage';


type Language = 'en' | 'fr' | 'es' | 'pt' | 'ar';
type FilterType = 'latest' | 'oldest' | 'mostViewed' | 'bestPerforming';
type DateRange = 'all' | '7d' | '30d' | '3m' | '1y' | 'custom';
type AppPhase = 'input' | 'fetching' | 'fetched' | 'scraping' | 'done';

// Helper component for form input groups
interface InputGroupProps {
  label: string;
  id: string;
  children: React.ReactNode;
}

const InputGroup: React.FC<InputGroupProps> = ({ label, id, children }) => (
  <div>
    <label htmlFor={id} className="block text-sm font-medium text-slate-300 mb-1">
      {label}
    </label>
    <div className="flex-grow flex items-center gap-2">
      {children}
    </div>
  </div>
);

/**
 * Formats a block of text for better readability in a CSV file by inserting newlines.
 * @param text The input string.
 * @param wordsPerLine The number of words before inserting a newline.
 * @returns The formatted string.
 */
const formatContentForCsv = (text: string, wordsPerLine: number = 7): string => {
  if (!text) return '';
  const words = text.split(/\s+/); // Split by any whitespace
  const lines = [];
  for (let i = 0; i < words.length; i += wordsPerLine) {
    lines.push(words.slice(i, i + wordsPerLine).join(' '));
  }
  return lines.join('\n');
};


// Main App Component
const App: React.FC = () => {
  const [channelUrl, setChannelUrl] = useState('');
  const [numVideos, setNumVideos] = useState<number>(10);
  const [youtubeApiKey, setYoutubeApiKey] = useState('');
  const [language, setLanguage] = useState<Language>('en');
  
  const [filterType, setFilterType] = useState<FilterType>('latest');
  const [dateRange, setDateRange] = useState<DateRange>('all');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  
  const [logs, setLogs] = useState<string[]>([]);
  const [phase, setPhase] = useState<AppPhase>('input');
  const [fetchedVideos, setFetchedVideos] = useState<VideoData[]>([]);
  const [scrapedData, setScrapedData] = useState<VideoData[]>([]);
  const [channelIdentifier, setChannelIdentifier] = useState<string>('');
  
  const [userTranscripts, setUserTranscripts] = useState<Record<string, string>>({});
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [currentEditingVideoId, setCurrentEditingVideoId] = useState<string | null>(null);

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);

  const settingsMenuRef = useRef<HTMLDivElement>(null);
  const appWindowRef = useRef<HTMLDivElement>(null);

  // History hooks
  const { history: apiKeyHistory, addToHistory: addApiKeyToHistory, clearHistory: clearApiKeyHistory } = useHistoryStorage('yt-api-key-history', 5);
  const { history: urlHistory, addToHistory: addUrlToHistory, clearHistory: clearUrlHistory } = useHistoryStorage('yt-channel-url-history', 5);

  const isBusy = phase === 'fetching' || phase === 'scraping';

  // Translation function
  const t = useCallback((key: keyof typeof translations.en, replacements?: {[key: string]: string | number}) => {
    let text = translations[language][key] || translations.en[key];
    if (replacements) {
        Object.entries(replacements).forEach(([placeholder, value]) => {
            text = text.replace(`{${placeholder}}`, String(value));
        });
    }
    return text;
  }, [language]);

  // Handle RTL layout & click outside for menu
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';

    const handleClickOutside = (event: MouseEvent) => {
        if (settingsMenuRef.current && !settingsMenuRef.current.contains(event.target as Node)) {
            setIsSettingsOpen(false);
        }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
        document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [language]);


  const addLog = useCallback((message: string) => {
    const timestamp = new Date().toLocaleTimeString('en-US', { hour12: false });
    setLogs(prev => [...prev, `${timestamp} - ${message}`]);
  }, []);
  
  const handleReset = () => {
    setPhase('input');
    setChannelUrl('');
    setNumVideos(10);
    setFetchedVideos([]);
    setScrapedData([]);
    setLogs([]);
    setDateRange('all');
    setStartDate('');
    setEndDate('');
    setChannelIdentifier('');
    setUserTranscripts({});
  }

  const handleMaximize = () => {
    if (!appWindowRef.current) return;
    if (!document.fullscreenElement) {
        appWindowRef.current.requestFullscreen().catch((err) => {
            console.error(`Error attempting to enable full-screen mode: ${err.message} (${err.name})`);
        });
    } else {
        document.exitFullscreen();
    }
  };

  const handleClearHistory = () => {
    clearApiKeyHistory();
    clearUrlHistory();
    setIsSettingsOpen(false);
    addLog(t('logHistoryCleared'));
  }

  const handleFetchVideos = async () => {
    if (!youtubeApiKey.trim()) {
        addLog(t('errorApiKeyRequired'));
        return;
    }
     if (!channelUrl.trim()) {
        addLog(t('errorChannelUrlRequired'));
        return;
    }
    
    // Add to history
    addApiKeyToHistory(youtubeApiKey);
    addUrlToHistory(channelUrl);

    const identifier = extractChannelIdentifier(channelUrl);
    const cleanIdentifier = identifier ? identifier.value.replace(/^@/, '') : 'channel';
    setChannelIdentifier(cleanIdentifier);

    setPhase('fetching');
    setLogs([]);
    setFetchedVideos([]);
    setScrapedData([]);
    setUserTranscripts({});
    addLog(t('logFetchingChannelInfo'));

    try {
        let videoPool: VideoData[];
        if (filterType === 'mostViewed') {
            addLog(` -> ${t('logFetchingMostViewed')}`);
            videoPool = await fetchMostViewedVideosData(channelUrl, youtubeApiKey);
        } else {
            addLog(` -> ${t('logFetchingLatest')}`);
            videoPool = await fetchChannelVideosData(channelUrl, youtubeApiKey, filterType);
        }

        addLog(t('logFetchedVideoPool', { count: videoPool.length }));

        // Step 2: Apply date range filter
        let filteredVideos = videoPool;
        if (dateRange !== 'all') {
            const now = new Date();
            
            if (dateRange === 'custom') {
                 if (startDate && endDate) {
                    const start = new Date(startDate + 'T00:00:00');
                    const end = new Date(endDate + 'T23:59:59');
                    filteredVideos = videoPool.filter(v => {
                        const videoDate = new Date(v.publish_date);
                        return videoDate >= start && videoDate <= end;
                    });
                    addLog(t('logAppliedCustomDateFilter', { count: filteredVideos.length, start: startDate, end: endDate }));
                }
            } else {
                 const pastDate = new Date();
                 if (dateRange === '7d') pastDate.setDate(now.getDate() - 7);
                 else if (dateRange === '30d') pastDate.setDate(now.getDate() - 30);
                 else if (dateRange === '3m') pastDate.setMonth(now.getMonth() - 3);
                 else if (dateRange === '1y') pastDate.setFullYear(now.getFullYear() - 1);
                 
                 filteredVideos = videoPool.filter(v => new Date(v.publish_date) >= pastDate);
                 addLog(t('logAppliedDateFilter', { count: filteredVideos.length, range: t(`dateRange_${dateRange}`) }));
            }
        }

        // Step 3: Apply sorting filter
        let sortedVideos: VideoData[] = [...filteredVideos]; // create a mutable copy
        addLog(t('logSortingVideos', { filter: t(`filterType_${filterType}`) }));
        
        switch (filterType) {
            case 'latest':
                sortedVideos.sort((a, b) => new Date(b.publish_date).getTime() - new Date(a.publish_date).getTime());
                break;
            case 'oldest':
                 addLog(` -> ${t('logSortingOldest')}`);
                 sortedVideos.sort((a, b) => new Date(a.publish_date).getTime() - new Date(b.publish_date).getTime());
                break;
            case 'mostViewed':
                sortedVideos.sort((a, b) => Number(b.view_count) - Number(a.view_count));
                break;
            case 'bestPerforming':
                if (sortedVideos.length > 1) {
                    addLog(t('logGeminiRanking'));
                    const rankedIds = await rankVideosByPerformance(sortedVideos);
                    // Create a map for quick lookups
                    const idRankMap = new Map(rankedIds.map((id, index) => [id, index]));
                    sortedVideos.sort((a, b) => {
                        const rankA = idRankMap.get(a.video_id) ?? Infinity;
                        const rankB = idRankMap.get(b.video_id) ?? Infinity;
                        return rankA - rankB;
                    });
                    addLog(t('logGeminiRankingComplete'));
                }
                break;
        }

        const finalVideos = sortedVideos.slice(0, numVideos);
        setFetchedVideos(finalVideos);
        setPhase('fetched');
        addLog(t('logFetchSuccess', { count: finalVideos.length }));
    } catch(error) {
        const errorMessage = error instanceof Error ? error.message : t('errorUnknown');
        addLog(`ERROR: ${errorMessage}`);
        setPhase('input');
    }
  };
  
  const handleStartScraping = async () => {
    if (fetchedVideos.length === 0) {
        addLog(t('logNoVideosToAnalyze'));
        return;
    }
    setPhase('scraping');
    addLog(t('logAnalysisStarted'));

    const videosToProcess = fetchedVideos;
    
    addLog(t('logFoundValidUrls', { count: videosToProcess.length }));
    
    const results: VideoData[] = [];
    for (const [index, videoData] of videosToProcess.entries()) {
        const logPrefix = `[${index + 1}/${videosToProcess.length}]`;
        
        try {
            // Step 1: Get deep analysis from Gemini
            addLog(t('logRequestingAnalysis', { title: videoData.title }));
            const analysisResult = await getDeepContentAnalysis(videoData.title, videoData.description, videoData.tags);
            
            // Step 2: Format the content client-side
            addLog(` -> ${t('logFormattingCsv')}`);
            const formattedContent = formatContentForCsv(analysisResult);

            // Step 3: Check for a user-provided transcript
            const userTranscript = userTranscripts[videoData.video_id];
            const finalTranscript = userTranscript 
              ? formatContentForCsv(userTranscript) 
              : t('transcriptNotGenerated');

            // Step 4: Assemble the final data object
            results.push({ 
              ...videoData, 
              transcript: finalTranscript, 
              content: formattedContent 
            });
            addLog(` -> ${t('logAnalysisReceived')}`);

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : t('errorUnknown');
            addLog(`${logPrefix} FAILED: ${errorMessage}`);
        }
    }
      
    setScrapedData(results);
    addLog("----------------------------------------");
    if (results.length > 0) {
        addLog(t('logAnalysisComplete', { processed: results.length, total: videosToProcess.length }));
        addLog(t('logCsvReady'));
    } else {
        addLog(t('logAnalysisFinishedNoData'));
    }
    setPhase('done');
  };
  
  const convertToCSV = (data: VideoData[]): string => {
    if (data.length === 0) return "";
    
    const headers: (keyof VideoData)[] = [
      'title', 'video_id', 'url', 'view_count', 'like_count', 
      'comment_count', 'publish_date', 'duration_seconds', 
      'description', 'tags', 'transcript', 'content'
    ];
    
    const csvRows = [headers.join(',')];

    for (const row of data) {
      const values = headers.map(header => {
        const value = row[header] === null || row[header] === undefined ? '' : row[header];
        const escaped = ('' + value).replace(/"/g, '""');
        return `"${escaped}"`;
      });
      csvRows.push(values.join(','));
    }
    return csvRows.join('\n');
  };

  const handleDownloadCsv = () => {
    if (scrapedData.length === 0) {
      addLog(t('logNoDataToDownload'));
      return;
    }
    
    addLog(t('logGeneratingCsv'));
    const csvData = convertToCSV(scrapedData);
    const blob = new Blob([csvData], { type: 'text/csv;charset=utf-8;' });
    
    const link = document.createElement("a");
    if (link.download !== undefined) {
      const url = URL.createObjectURL(blob);
      link.setAttribute("href", url);
      link.setAttribute("download", `${channelIdentifier}_data.csv`);
      link.style.visibility = 'hidden';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      addLog(t('logDownloadInitiated'));
    }
  };
  
  const handleDeleteVideo = (video_id: string) => {
    const videoToRemove = fetchedVideos.find(v => v.video_id === video_id);
    setFetchedVideos(prevVideos => prevVideos.filter(v => v.video_id !== video_id));
    setUserTranscripts(prev => {
        const newTranscripts = {...prev};
        delete newTranscripts[video_id];
        return newTranscripts;
    });
    if (videoToRemove) {
      addLog(t('logVideoRemoved', { url: videoToRemove.url }));
    }
  };

  const handleOpenModal = (videoId: string) => {
    setCurrentEditingVideoId(videoId);
    setIsModalOpen(true);
  };

  const handleSaveTranscript = (transcript: string) => {
    if (currentEditingVideoId) {
      setUserTranscripts(prev => ({
        ...prev,
        [currentEditingVideoId]: transcript,
      }));
      addLog(t('logTranscriptSaved', { videoId: currentEditingVideoId }));
    }
    setIsModalOpen(false);
    setCurrentEditingVideoId(null);
  };

  const FilterButton: React.FC<{ type: FilterType; label: string }> = ({ type, label }) => (
    <button
        onClick={() => setFilterType(type)}
        disabled={isBusy}
        className={`px-4 py-2 text-sm font-semibold rounded-md transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-50 ${
            filterType === type 
            ? 'bg-blue-600 text-white shadow-md' 
            : 'bg-slate-700 hover:bg-slate-600 text-slate-300'
        }`}
    >
        {label}
    </button>
  );


  return (
    <>
    <div className="min-h-screen bg-slate-900 text-slate-300 p-4 sm:p-8 flex items-center justify-center">
      <div ref={appWindowRef} className="w-full max-w-4xl mx-auto bg-slate-800/80 backdrop-blur-sm border border-slate-700 rounded-xl shadow-2xl flex flex-col overflow-hidden transition-all duration-300">
        
        {/* Title Bar */}
        <header className="h-11 bg-slate-900/70 border-b border-slate-700 flex items-center px-4 justify-between flex-shrink-0">
            {/* Left: Window Controls */}
            <div className="flex items-center gap-2">
                <button onClick={handleReset} className="w-3.5 h-3.5 bg-red-500 rounded-full hover:bg-red-600 transition-colors" aria-label="Close"></button>
                <button onClick={() => setIsMinimized(!isMinimized)} className="w-3.5 h-3.5 bg-yellow-500 rounded-full hover:bg-yellow-600 transition-colors" aria-label="Minimize"></button>
                <button onClick={handleMaximize} className="w-3.5 h-3.5 bg-green-500 rounded-full hover:bg-green-600 transition-colors" aria-label="Maximize"></button>
            </div>
            
            {/* Center: Title */}
            <h1 className="text-base font-semibold text-slate-200 tracking-tight hidden sm:block">{t('appTitle')}</h1>

            {/* Right: Settings & Language */}
            <div className="flex items-center gap-4">
                 <div ref={settingsMenuRef} className="relative">
                    <button 
                        onClick={() => setIsSettingsOpen(!isSettingsOpen)} 
                        className="p-2 text-slate-400 hover:text-white hover:bg-slate-700 rounded-md transition-colors"
                        aria-label={t('settingsMenuTitle')}
                    >
                         <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                            <path fillRule="evenodd" d="M11.49 3.17c-.38-1.56-2.6-1.56-2.98 0l-.1.41a1.5 1.5 0 01-2.1 1.45l-.41-.1c-1.56-.38-3.26.83-2.88 2.38l.1.41a1.5 1.5 0 01-1.45 2.1l-.41.1c-1.56.38-1.56 2.6 0 2.98l.41.1a1.5 1.5 0 011.45 2.1l-.1.41c-.38 1.56.83 3.26 2.38 2.88l.41-.1a1.5 1.5 0 012.1 1.45l.1.41c.38 1.56 2.6 1.56 2.98 0l.1-.41a1.5 1.5 0 012.1-1.45l.41.1c1.56.38 3.26-.83 2.88-2.38l-.1-.41a1.5 1.5 0 011.45-2.1l.41-.1c-1.56-.38-1.56-2.6 0-2.98l-.41-.1a1.5 1.5 0 01-1.45-2.1l.1-.41c.38-1.56-.83-3.26-2.38-2.88l-.41.1a1.5 1.5 0 01-2.1-1.45l-.1-.41zM10 13a3 3 0 100-6 3 3 0 000 6z" clipRule="evenodd" />
                        </svg>
                    </button>
                    {isSettingsOpen && (
                        <div className="absolute top-full mt-2 ltr:right-0 rtl:left-0 w-48 bg-slate-800 border border-slate-600 rounded-md shadow-lg z-10 py-1">
                            <button
                                onClick={handleClearHistory}
                                className="w-full text-left px-4 py-2 text-sm text-slate-300 hover:bg-slate-700"
                            >
                                {t('clearHistoryButton')}
                            </button>
                        </div>
                    )}
                </div>
                 <select 
                     id="language-select" 
                     value={language}
                     onChange={(e) => setLanguage(e.target.value as Language)}
                     className="bg-slate-700/50 border border-slate-600 rounded-md px-2 py-1 text-xs text-slate-200 focus:ring-1 focus:ring-blue-500 focus:border-blue-500 outline-none"
                     aria-label={t('languageLabel')}
                    >
                        <option value="en">EN</option>
                        <option value="fr">FR</option>
                        <option value="es">ES</option>
                        <option value="pt">PT</option>
                        <option value="ar">AR</option>
                   </select>
            </div>
        </header>
        
        {/* Content Area */}
        <div className={`transition-all duration-500 ease-in-out ${isMinimized ? 'max-h-0 opacity-0 invisible' : 'max-h-[85vh] opacity-100 visible'}`}>
            <div className="p-6 sm:p-8 space-y-6 overflow-y-auto" style={{maxHeight: 'calc(85vh - 2.75rem)'}}>
              <div className="text-center">
                <p className="text-slate-400 -mt-4">{t('appSubtitle')}</p>
              </div>

              <main className="space-y-6">
                <div className="p-4 bg-blue-900/20 border border-blue-700 rounded-lg">
                     <InputGroup label={t('apiKeyLabel')} id="youtube-api-key">
                        <input
                            id="youtube-api-key"
                            type="password"
                            value={youtubeApiKey}
                            onChange={(e) => setYoutubeApiKey(e.target.value)}
                            placeholder={t('apiKeyPlaceholder')}
                            className="w-full bg-slate-700 border border-slate-600 rounded-md px-3 py-2 text-slate-200 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                            disabled={isBusy}
                            list="api-key-suggestions"
                        />
                        <datalist id="api-key-suggestions">
                           {apiKeyHistory.map((key, i) => <option key={i} value={key} />)}
                        </datalist>
                     </InputGroup>
                </div>
                
                {/* Step 1: Input Channel Info */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="md:col-span-2">
                     <InputGroup label={t('channelUrlLabel')} id="channel-url">
                        <input
                            id="channel-url"
                            type="text"
                            value={channelUrl}
                            onChange={(e) => setChannelUrl(e.target.value)}
                            placeholder={t('channelUrlPlaceholder')}
                            className="w-full bg-slate-700 border border-slate-600 rounded-md px-3 py-2 text-slate-200 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                            disabled={isBusy}
                            list="url-suggestions"
                        />
                        <datalist id="url-suggestions">
                            {urlHistory.map((url, i) => <option key={i} value={url} />)}
                        </datalist>
                     </InputGroup>
                  </div>
                   <div>
                     <InputGroup label={t('videosToFetchLabel', {numVideos})} id="num-videos">
                        <NumberInput
                            value={numVideos}
                            onChange={setNumVideos}
                            min={1}
                            max={100}
                            disabled={isBusy}
                        />
                     </InputGroup>
                  </div>
                </div>

                {/* Filter Controls */}
                 <div className="p-4 bg-slate-900/30 border border-slate-700 rounded-lg space-y-4">
                    <h3 className="text-md font-semibold text-slate-200">{t('filterOptionsTitle')}</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <InputGroup label={t('filterTypeLabel')} id="filter-type">
                               <div className="flex flex-wrap gap-2">
                                    <FilterButton type="latest" label={t('filterType_latest')} />
                                    <FilterButton type="oldest" label={t('filterType_oldest')} />
                                    <FilterButton type="mostViewed" label={t('filterType_mostViewed')} />
                                    <FilterButton type="bestPerforming" label={t('filterType_bestPerforming')} />
                               </div>
                            </InputGroup>
                        </div>
                         <div>
                            <InputGroup label={t('dateRangeLabel')} id="date-range">
                                <select 
                                    id="date-range"
                                    value={dateRange}
                                    onChange={(e) => setDateRange(e.target.value as DateRange)}
                                    disabled={isBusy}
                                    className="w-full bg-slate-700 border border-slate-600 rounded-md px-3 py-2 text-slate-200 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                >
                                   <option value="all">{t('dateRange_all')}</option>
                                   <option value="7d">{t('dateRange_7d')}</option>
                                   <option value="30d">{t('dateRange_30d')}</option>
                                   <option value="3m">{t('dateRange_3m')}</option>
                                   <option value="1y">{t('dateRange_1y')}</option>
                                   <option value="custom">{t('dateRange_custom')}</option>
                                </select>
                            </InputGroup>
                         </div>
                    </div>
                    {dateRange === 'custom' && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 animate-fade-in">
                            <InputGroup label={t('startDateLabel')} id="start-date">
                                 <input
                                    id="start-date"
                                    type="date"
                                    value={startDate}
                                    onChange={(e) => setStartDate(e.target.value)}
                                    disabled={isBusy}
                                    className="w-full bg-slate-700 border border-slate-600 rounded-md px-3 py-2 text-slate-200 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                />
                            </InputGroup>
                            <InputGroup label={t('endDateLabel')} id="end-date">
                                <input
                                    id="end-date"
                                    type="date"
                                    value={endDate}
                                    onChange={(e) => setEndDate(e.target.value)}
                                    disabled={isBusy}
                                    className="w-full bg-slate-700 border border-slate-600 rounded-md px-3 py-2 text-slate-200 focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
                                />
                            </InputGroup>
                        </div>
                    )}
                 </div>


                {/* Fetched URLs Display */}
                {fetchedVideos.length > 0 && (
                  <div className="space-y-2 pt-4">
                     <h3 className="text-md font-semibold text-slate-200">{t('fetchedUrlsTitle')}</h3>
                     <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2 text-sm text-slate-400">
                      {fetchedVideos.map((video) => (
                        <div key={video.video_id} className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 truncate">
                            <span className="font-mono text-slate-500">{fetchedVideos.indexOf(video) + 1}.</span>
                            <a href={video.url} target="_blank" rel="noopener noreferrer" className="truncate hover:text-blue-400">{video.url}</a>
                          </div>
                          <div className="flex items-center gap-1.5 flex-shrink-0">
                             <button 
                                onClick={() => handleOpenModal(video.video_id)}
                                disabled={isBusy}
                                className={`p-1.5 rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                                    userTranscripts[video.video_id]
                                    ? 'bg-green-500/20 text-green-400 hover:bg-green-500/40'
                                    : 'bg-slate-700 text-slate-300 hover:bg-slate-600'
                                }`}
                                aria-label={t(userTranscripts[video.video_id] ? 'editTranscriptButton' : 'addTranscriptButton')}
                             >
                                {userTranscripts[video.video_id] ? (
                                     <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                        <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                                    </svg>
                                ) : (
                                    <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                        <path d="M8 3a1 1 0 011-1h2a1 1 0 110 2H9a1 1 0 01-1-1z" />
                                        <path d="M6 3a2 2 0 00-2 2v11a2 2 0 002 2h8a2 2 0 002-2V5a2 2 0 00-2-2 3 3 0 01-3 3H9a3 3 0 01-3-3z" />
                                    </svg>
                                )}
                             </button>
                             <button 
                                onClick={() => handleDeleteVideo(video.video_id)}
                                disabled={isBusy}
                                className="p-1.5 bg-slate-700 text-red-400 rounded-md hover:bg-red-500 hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                aria-label={t('deleteVideoLabel')}
                              >
                                 <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                                    <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                                </svg>
                              </button>
                          </div>
                        </div>
                      ))}
                     </div>
                  </div>
                )}
                
                {/* Action Buttons */}
                <div className="flex flex-col sm:flex-row gap-4 justify-center pt-4 border-t border-slate-700 flex-wrap">
                    {phase !== 'fetched' && phase !== 'done' && phase !== 'scraping' &&(
                      <button 
                        onClick={handleFetchVideos} 
                        disabled={isBusy} 
                        className="w-full sm:w-auto bg-purple-600 hover:bg-purple-700 disabled:bg-purple-800 disabled:text-slate-400 disabled:cursor-wait text-white font-bold py-3 px-8 rounded-lg text-lg transition-all duration-300 shadow-lg hover:shadow-purple-500/50"
                      >
                        {phase === 'fetching' ? t('fetchingButton') : t('fetchButton')}
                      </button>
                    )}

                    {(phase === 'fetched' || phase === 'done' || phase === 'scraping') && (
                       <button 
                        onClick={handleStartScraping} 
                        disabled={isBusy || fetchedVideos.length === 0}
                        className="w-full sm:w-auto bg-blue-600 hover:bg-blue-700 disabled:bg-blue-800 disabled:text-slate-400 disabled:cursor-wait text-white font-bold py-3 px-8 rounded-lg text-lg transition-all duration-300 shadow-lg hover:shadow-blue-500/50"
                      >
                        {phase === 'scraping' ? t('analyzingButton') : t('analyzeButton')}
                      </button>
                    )}

                     {phase === 'done' && scrapedData.length > 0 && (
                        <button 
                          onClick={handleDownloadCsv} 
                          className="w-full sm:w-auto bg-green-600 hover:bg-green-700 text-white font-bold py-3 px-8 rounded-lg text-lg transition-all duration-300 shadow-lg hover:shadow-green-500/50"
                        >
                          {t('downloadCsvButton')}
                        </button>
                      )}
                      { (phase === 'fetched' || phase === 'done') && (
                        <button 
                          onClick={handleReset} 
                          className="w-full sm:w-auto bg-slate-600 hover:bg-slate-700 text-white font-bold py-3 px-8 rounded-lg text-lg transition-all duration-300"
                        >
                          {t('resetButton')}
                        </button>
                      )}
                </div>
                
                <LogView logs={logs} title={t('progressLogTitle')} />
                
                <div className="text-xs text-slate-400 space-y-4 pt-4 border-t border-slate-700">
                    <div>
                        <h3 className="font-bold text-slate-300 mb-1">{t('instructionsTitle')}</h3>
                        <ol className="list-decimal list-inside space-y-1">
                            <li>{t('instruction1')}</li>
                            <li>{t('instruction2')}</li>
                            <li>{t('instruction3')}</li>
                            <li>{t('instruction4')}</li>
                            <li>{t('instruction5')}</li>
                            <li>{t('instruction6')}</li>
                             <li>{t('instruction7')}</li>
                        </ol>
                    </div>
                </div>

              </main>
            </div>
        </div>
      </div>
    </div>
    {isModalOpen && currentEditingVideoId && (
        <TranscriptionModal
            isOpen={isModalOpen}
            onClose={() => setIsModalOpen(false)}
            onSave={handleSaveTranscript}
            initialTranscript={userTranscripts[currentEditingVideoId] || ''}
            videoId={currentEditingVideoId}
            t={t}
        />
    )}
    </>
  );
};

export default App;
