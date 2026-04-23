# Nole Toolkit

A powerful desktop application built with Tauri for exporting YouTube comments, replies, and subtitles to structured text files.

## Overview

Nole Toolkit is a specialized tool designed for content creators, researchers, and data analysts who need to extract and organize YouTube video metadata, comments, and subtitles. The application provides an intuitive interface with batch processing capabilities, multiple export formats, and comprehensive filtering options.

## Features

### Core Functionality
- **Batch Processing**: Process multiple YouTube URLs simultaneously
- **Comment Export**: Extract comments and replies with metadata (author, votes, timestamps)
- **Subtitle Export**: Download video transcripts and captions in multiple languages
- **Multiple Formats**: Export to Markdown (.md) or Plain Text (.txt)
- **Smart Sorting**: Sort comments by recent or popularity
- **Rate Limiting**: Configurable delays between requests to avoid API restrictions

### Export Options
- **Individual Files**: Separate files for each video
- **Master File**: Combined export of all comments
- **Summary Report**: Statistical overview of exported data
- **Metadata**: Video information (title, channel, upload date, duration, views)

### User Interface
- **Dark/Light Theme**: System-aware theme switching
- **Real-time Progress**: Live processing status and statistics
- **Queue Management**: Visual queue with status indicators
- **Log Panel**: Detailed technical logs for debugging
- **Drag & Drop**: Easy URL input via paste or file loading

### Advanced Settings
- **Item Limits**: Control maximum number of comments per video
- **Request Delays**: Fine-tune request timing
- **Language Preferences**: Prioritize subtitle languages (Russian, English)
- **Output Organization**: Structured folder hierarchy
- **Auto-open**: Automatically open output folder after completion

## Installation

### Prerequisites
- **Node.js** (v16 or higher)
- **Python** (v3.7 or higher) with required packages:
  ```bash
  pip install yt-dlp youtube-comment-downloader requests
  ```

### Setup

1. **Clone the repository**:
   ```bash
   git clone <repository-url>
   cd nole-toolkit
   ```

2. **Install dependencies**:
   ```bash
   npm install
   ```

3. **Run the application**:
   ```bash
   npm run tauri dev
   ```

### Build for Production

```bash
# Build for current platform
npm run tauri build

# Build for specific platforms
npm run tauri build --target x86_64-pc-windows-msvc    # Windows
npm run tauri build --target x86_64-apple-darwin       # macOS
npm run tauri build --target x86_64-unknown-linux-gnu  # Linux
```

## Usage

### Basic Workflow

1. **Add URLs**: 
   - Paste YouTube URLs in the input area
   - Load URLs from a text file
   - Use clipboard paste functionality

2. **Configure Export**:
   - Select export format (Markdown/Plain Text)
   - Choose comment sorting (Recent/Popular)
   - Set limits and delays as needed

3. **Set Output Directory**:
   - Choose where to save exported files
   - Files are organized in subfolders (comments/, subtitles/)

4. **Start Processing**:
   - Click "Export" to begin batch processing
   - Monitor progress in real-time
   - View detailed logs in the log panel

### Interface Elements

#### Main Panel
- **Input Area**: Text area for pasting YouTube URLs
- **Export Options**: Checkboxes for comments and subtitles
- **Format Selection**: Dropdown for output format
- **Output Directory**: Path selection with browse button

#### Queue Panel
- **Queue List**: Visual representation of processing queue
- **Status Indicators**: Color-coded status (pending/running/done/error)
- **Progress Bar**: Overall progress visualization
- **Statistics**: Real-time count of processed videos and comments

#### Settings Modal
- **Comment Sorting**: Recent or popular sorting
- **File Options**: Master file and summary generation
- **Behavior Settings**: Auto-open folder, success sound
- **Rate Limits**: Maximum items and delay controls

### File Structure

```
output_directory/
├── comments/
│   ├── video_title_1.md
│   ├── video_title_2.md
│   └── ...
├── subtitles/
│   ├── video_title_1.md
│   ├── video_title_2.md
│   └── ...
├── all_comments.md          # Combined comments (if enabled)
└── summary.md              # Export statistics (if enabled)
```

## Export Formats

### Markdown Format
```markdown
# Video Title

**Video ID:** abc123
**URL:** https://youtube.com/watch?v=abc123
**Channel:** Channel Name
**Upload date:** 2023-12-01
**Duration:** 10:25
**Views:** 1,234,567
**Total items:** 150
**Comments:** 120
**Replies:** 30

## Discussion

**Author: User Name · 👍 42 · 2 days ago**
This is an amazing video! The content is really helpful.

> **Author: Reply User · 👍 5 · 1 day ago**
> Thanks for sharing this!
```

### Plain Text Format
```
VIDEO ID: abc123
URL: https://youtube.com/watch?v=abc123
TITLE: Video Title
CHANNEL: Channel Name
UPLOAD DATE: 2023-12-01
DURATION: 10:25
VIEWS: 1,234,567
TOTAL ITEMS: 150
COMMENTS: 120
REPLIES: 30

DISCUSSION

Author: User Name · 👍 42 · 2 days ago
This is an amazing video! The content is really helpful.

Author: Reply User · 👍 5 · 1 day ago
Thanks for sharing this!
```

## Configuration

### State Persistence
The application automatically saves:
- Theme preference
- Output directory
- Export format
- Success sound setting
- Other user preferences

### Rate Limiting
- **Request Sleep**: Delay between individual comment fetches (default: 20ms)
- **Between Sleep**: Delay between video processing (default: 500ms)
- **Maximum Items**: Limit comments per video (0 = unlimited)

### Language Support
- **UI**: Russian interface
- **Subtitles**: Automatic language detection with preference for Russian and English
- **Comments**: Russian comment processing

## Technical Architecture

### Frontend (Tauri + Web)
- **Tauri**: Cross-platform desktop application framework
- **Vanilla JavaScript**: No frontend framework dependencies
- **CSS**: Custom styling with dark/light theme support
- **Event System**: Real-time communication between frontend and backend

### Backend (Rust + Python)
- **Rust**: Tauri backend handling file operations and system integration
- **Python Worker**: Heavy lifting for YouTube data extraction
- **JSON Communication**: Structured data exchange between components

### Dependencies
- **yt-dlp**: YouTube data extraction
- **youtube-comment-downloader**: Comment scraping
- **requests**: HTTP client for subtitle downloads
- **Tauri plugins**: System integration (file dialogs, window management)

## Troubleshooting

### Common Issues

**Python Not Found**
- Ensure Python is installed and in PATH
- Verify required packages are installed: `pip install yt-dlp youtube-comment-downloader requests`

**Empty Results**
- Check if videos have comments/subtitles enabled
- Verify URLs are correct and accessible
- Review logs for specific error messages

**Performance Issues**
- Adjust request delays in settings
- Reduce maximum items per video
- Monitor system resource usage

### Debug Mode
Enable detailed logging:
1. Open the log panel (click "Show Log" button)
2. Monitor real-time processing messages
3. Check for error messages in red text

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Test thoroughly
5. Submit a pull request

## License

This project is licensed under the MIT License. See LICENSE file for details.

## Support

For issues and feature requests:
- Check the troubleshooting section
- Review existing issues on GitHub
- Create a new issue with detailed description

---

Built with ❤️ using Tauri, Rust, and Python
